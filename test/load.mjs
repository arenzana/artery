// Starts Artery and puts load on it: `node load.mjs`, or `node load.mjs -churn 12m` to have people come and go.
import { spawnSync } from "node:child_process";
import { spawn } from "node:child_process";
import { SECRET, startArtery } from "./lib/artery.mjs";

// Loopback, unless ADDRESS says otherwise: macOS takes twice as long to send to an address of its own network.
const artery = await startArtery({ env: { MEDIA_ADDRESSES: process.env.ADDRESS ?? "127.0.0.1" }, apps: [{ key: "demo", secret: SECRET, maxPeople: 100, maxCalls: 1000 }] });
const load = process.env.LOAD ?? "./load/load";
if (!process.env.LOAD) spawnSync("go", ["build", "-o", "load", "."], { cwd: new URL("./load", import.meta.url), stdio: "inherit" });
const child = spawn(load, ["-url", `${artery.url.replace("http", "ws")}/v1/join`, "-secret", SECRET, "-pid", artery.pid, "-metrics", `http://127.0.0.1:${artery.metricsPort}/metrics`, ...process.argv.slice(2)], { cwd: new URL(".", import.meta.url), stdio: "inherit" });
const code = await new Promise((done) => child.on("exit", done));
console.log(JSON.stringify(await artery.metrics()));
const stopped = await artery.stop();
if (artery.log.split("\n").length > 3) console.log(artery.log);
process.exit(code || stopped);
