// One call through the container, set up as docs/hosting.md says: `docker build -t artery-test .` comes first.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { SECRET, freePort, until } from "./lib/artery.mjs";
import { enter, hears, launchers, openPage, startPages } from "./lib/browsers.mjs";

const docker = (...given) => execFileSync("docker", given, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
const open = {};
let id, pages, url;
before(async () => {
  const folder = mkdtempSync(join(tmpdir(), "artery-docker-"));
  writeFileSync(join(folder, "apps.json"), JSON.stringify({ apps: [{ key: "demo", secret: SECRET }] }));
  chmodSync(folder, 0o755);
  const [port, media] = [await freePort(), await freePort()];
  id = docker("run", "-d", "--rm", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", ...(process.env.CPUS ? ["--cpuset-cpus", process.env.CPUS] : []), "-p", `127.0.0.1:${port}:7880`, "-p", `127.0.0.1:${media}:7882/udp`, "-v", `${folder}/apps.json:/etc/artery/apps.json:ro`, "-e", "APPS_FILE=/etc/artery/apps.json", "-e", `MEDIA_ADDRESSES=127.0.0.1:${media}`, "artery-test");
  url = `http://127.0.0.1:${port}`;
  await until("the container is up", () => fetch(`${url}/up`).then((r) => r.ok, () => false));
  pages = await startPages({ url });
  [open.chromium, open.webkit] = await Promise.all([launchers.chromium(), launchers.webkit()]);
});
after(async () => {
  await Promise.all([open.chromium?.close(), open.webkit?.close()]);
  pages?.close();
  if (id) docker("stop", "-t", "8", id);
});

test("Chromium and WebKit hear each other through the container", async () => {
  const [maya, leo] = [await openPage(open.chromium, pages), await openPage(open.webkit, pages)];
  await enter(maya, "docker", "maya", { frequency: 500 });
  await enter(leo, "docker", "leo", { frequency: 1200 });
  await hears(maya, { leo: 1200 });
  await hears(leo, { maya: 500 });
});

test("it isn't root, and it's small", () => {
  assert.notEqual(docker("inspect", "-f", "{{.Config.User}}", "artery-test"), "");
  assert.notEqual(docker("inspect", "-f", "{{.Config.User}}", "artery-test"), "0");
  const megabytes = Number(docker("inspect", "-f", "{{.Size}}", "artery-test")) / 1e6;
  console.log(`    the image has ${megabytes.toFixed(0)} MB; ${docker("stats", "--no-stream", "--format", "{{.MemUsage}}", id)}`);
  assert.ok(megabytes < 150);
});
