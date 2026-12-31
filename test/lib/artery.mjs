// Starts Artery for a test, signs passes for it, and stops it again.
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createSocket } from "node:dgram";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../..", import.meta.url));
export const SECRET = "a-secret-for-tests-that-is-long-enough";
export const OTHER = "another-apps-secret-0123456789-abcdef";
/** This machine's own address, which its browsers reach without a network. Firefox sends no media to 127.0.0.1. */
export const NEAR = Object.values(networkInterfaces()).flat().find((it) => it.family === "IPv4" && !it.internal)?.address ?? "127.0.0.1";
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const part = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
export function sign(claims, secret = SECRET, header = { alg: "HS256", typ: "JWT" }) {
  const body = `${part(header)}.${part(claims)}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}
export function pass(call, sub, more = {}, secret = SECRET) {
  const now = Math.floor(Date.now() / 1000);
  return sign({ iss: "demo", call, sub, name: sub, iat: now, exp: now + 300, ...more }, secret);
}

/** A port that's free for TCP and for UDP, since it may be used for either. */
export const freePort = () =>
  new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, () => {
      const { port } = probe.address();
      const datagrams = createSocket("udp4");
      datagrams.once("error", () => probe.close(() => freePort().then(done, fail)));
      datagrams.bind(port, () => datagrams.close(() => probe.close(() => done(port))));
    });
  });

/** Waits until something is true, and says what wasn't if it never is. */
export async function until(what, test, within = 15_000) {
  const end = Date.now() + within;
  let last;
  while (Date.now() < end) {
    last = await test();
    if (last) return last;
    await sleep(100);
  }
  throw new Error(`Never happened within ${within} ms: ${what}`);
}

export async function startArtery({ apps, env = {}, ports, binary = process.env.ARTERY ?? join(root, "server/build/artery") } = {}) {
  const [port, metricsPort, mediaPort] = ports ?? [await freePort(), await freePort(), await freePort()];
  const folder = mkdtempSync(join(tmpdir(), "artery-"));
  const file = join(folder, "apps.json");
  writeFileSync(file, JSON.stringify({ apps: apps ?? [{ key: "demo", secret: SECRET }, { key: "other", secret: OTHER }] }));
  const child = spawn(binary, [], {
    env: { PATH: process.env.PATH, APPS_FILE: file, PORT: port, METRICS_PORT: metricsPort, MEDIA_PORT: mediaPort, MEDIA_ADDRESSES: NEAR, CLIENT_FILE: join(root, "client/dist/artery.js"), ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let log = "";
  child.stderr.on("data", (data) => (log += data));
  const ended = new Promise((done) => child.on("exit", (code, signal) => done(code ?? signal)));
  const url = `http://127.0.0.1:${port}`;
  const artery = {
    url, port, mediaPort, metricsPort, ports: [port, metricsPort, mediaPort], pid: child.pid, ended,
    get log() { return log; },
    get isRunning() { return child.exitCode === null && child.signalCode === null; },
    async stop(signal = "SIGTERM") {
      child.kill(signal);
      const code = await ended;
      rmSync(folder, { recursive: true, force: true });
      return code;
    },
    api: (method, path, { key = "demo", secret = SECRET, body, headers = {} } = {}) =>
      fetch(`${url}/v1/apps/${key}${path}`, { method, headers: { Authorization: `Bearer ${secret}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }),
    async metrics() {
      const text = await (await fetch(`http://127.0.0.1:${metricsPort}/metrics`)).text();
      return Object.fromEntries([...text.matchAll(/^artery_(\w+) (\d+)$/gm)].map(([, name, value]) => [name, Number(value)]));
    },
  };
  await until(`Artery starts (${log})`, () => {
    if (!artery.isRunning) throw new Error(`Artery ended: ${log}`);
    return fetch(`${url}/up`).then((r) => r.ok, () => false);
  }, 10_000);
  return artery;
}
