// The container's ports, as compose.yaml and docs/hosting.md have them. `docker build -t artery-test .` comes first. No browsers.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SECRET, freePort, until } from "./lib/artery.mjs";

const run = (given, env = process.env) => execFileSync("docker", given, { env, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();

/** What compose.yaml comes to with these in the environment: the media's ports, and what Artery is told. */
function composed(more) {
  const file = join(import.meta.dirname, "../compose.yaml");
  const { services } = JSON.parse(run(["compose", "-f", file, "--env-file", "/dev/null", "config", "--format", "json"], { PATH: process.env.PATH, HOME: process.env.HOME, ...more }));
  const { ports, environment } = services.artery;
  return { environment, media: ports.filter((it) => it.target !== 7880 && it.target !== 7881).map((it) => `${it.host_ip ?? ""} ${it.published}:${it.target}/${it.protocol}`) };
}

test("compose.yaml publishes the port for media over TCP that Artery is told, on the address it's given", () => {
  const usual = composed({ MEDIA_ADDRESSES: "203.0.113.8" });
  assert.deepEqual(usual.media, [" 7882:7882/udp", " 7882:7882/tcp"]);
  assert.equal(usual.environment.MEDIA_TCP_PORT, "7882");
  const other = composed({ MEDIA_ADDRESSES: "203.0.113.8", MEDIA_TCP_PORT: "443", MEDIA_TCP_ON: "203.0.113.8" });
  assert.deepEqual(other.media, [" 7882:7882/udp", "203.0.113.8 443:443/tcp"]);
  assert.equal(other.environment.MEDIA_TCP_PORT, "443");
});

test("compose.yaml keeps the counts on this machine, where Docker can reach them, and has limits", async (t) => {
  const file = join(import.meta.dirname, "../compose.yaml");
  const { services: { artery } } = JSON.parse(run(["compose", "-f", file, "--env-file", "/dev/null", "config", "--format", "json"], { PATH: process.env.PATH, HOME: process.env.HOME, MEDIA_ADDRESSES: "203.0.113.8" }));
  assert.equal(artery.ports.find((it) => it.target === 7881).host_ip, "127.0.0.1");
  assert.deepEqual([Number(artery.mem_limit), artery.pids_limit, artery.ulimits.nofile], [2 ** 31, 64, 16384]);
  const folder = mkdtempSync(join(tmpdir(), "artery-counts-"));
  writeFileSync(join(folder, "apps.json"), JSON.stringify({ apps: [{ key: "demo", secret: SECRET }] }));
  chmodSync(folder, 0o755);
  const port = await freePort();
  const id = run(["run", "-d", "--rm", "--read-only", "--cap-drop", "ALL", "--memory", String(artery.mem_limit), "--pids-limit", String(artery.pids_limit), "--ulimit", `nofile=${artery.ulimits.nofile}`, "-p", `127.0.0.1:${port}:7881`, "-v", `${folder}/apps.json:/etc/artery/apps.json:ro`, ...Object.entries({ ...artery.environment }).flatMap(([name, value]) => ["-e", `${name}=${value}`]), "artery-test"]);
  t.after(() => run(["stop", "-t", "8", id]));
  await until("the counts answer", () => fetch(`http://127.0.0.1:${port}/metrics`).then(async (it) => (await it.text()).includes("artery_calls 0"), () => false));
});

test("with the machine's own network, as hosting.md has it, nothing is published and the API and the counts stay on this machine", () => {
  const folder = mkdtempSync(join(tmpdir(), "artery-host-"));
  const page = readFileSync(join(import.meta.dirname, "../docs/hosting.md"), "utf8");
  const more = join(folder, "compose.override.yaml");
  writeFileSync(more, [...page.matchAll(/^```yaml\n(.*?)^```/gms)].map((it) => it[1]).find((it) => it.includes("network_mode: host")));
  const { services: { artery } } = JSON.parse(run(["compose", "-f", join(import.meta.dirname, "../compose.yaml"), "-f", more, "--env-file", "/dev/null", "config", "--format", "json"], { PATH: process.env.PATH, HOME: process.env.HOME, MEDIA_ADDRESSES: "203.0.113.8" }));
  assert.deepEqual([artery.network_mode, artery.ports ?? []], ["host", []]);
  assert.deepEqual([artery.environment.LISTEN_ON, artery.environment.METRICS_ON], ["127.0.0.1", "127.0.0.1"]);
});

test("media over TCP can be on port 443, without root or any capability", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "artery-compose-"));
  writeFileSync(join(folder, "apps.json"), JSON.stringify({ apps: [{ key: "demo", secret: SECRET }] }));
  chmodSync(folder, 0o755);
  const port = await freePort();
  const id = run(["run", "-d", "--rm", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "-p", `127.0.0.1:${port}:443`, "-v", `${folder}/apps.json:/etc/artery/apps.json:ro`, "-e", "APPS_FILE=/etc/artery/apps.json", "-e", "MEDIA_ADDRESSES=203.0.113.8", "-e", "MEDIA_TCP_PORT=443", "artery-test"]);
  t.after(() => run(["stop", "-t", "8", id]));
  // Docker's own end answers at once, whoever is behind it, and cuts the line if nobody is. Artery keeps it.
  await until("the line stays open", () => new Promise((done) => {
    const line = connect(port, "127.0.0.1");
    const end = (isOpen) => { line.destroy(); done(isOpen); };
    line.on("error", () => end(false)).on("close", () => end(false));
    setTimeout(() => end(true), 500);
  }));
});
