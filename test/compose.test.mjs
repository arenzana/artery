// The container's ports, as compose.yaml and docs/hosting.md have them. `docker build -t artery-test .` comes first. No browsers.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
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
