// Makes dist/artery.js, one file with the worker's code inside it, and its types.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const common = { bundle: true, write: false, target: "es2022", legalComments: "none", logLevel: "warning" };
const text = async (options) => (await build({ ...common, ...options })).outputFiles[0].text;
const worker = await text({ entryPoints: ["src/worker.ts"], format: "iife", minify: true });
// Their licence asks for its whole text in every copy.
const inside = ["@hpke/core", "@hpke/common", "@noble/post-quantum", "@noble/curves", "@noble/hashes"];
const notice = `/*!\nArtery contains these.\n${inside.map((name) => `\n${name}\n\n${readFileSync(`node_modules/${name}/LICENSE`, "utf8").trim()}\n`).join("")}*/`;
const page = await text({ entryPoints: ["src/artery.ts"], format: "esm", define: { ARTERY_WORKER: JSON.stringify(worker) }, banner: { js: notice } });
execFileSync("npx", ["tsc", "-p", "."], { stdio: "inherit" });
mkdirSync("dist", { recursive: true });
// Whole or not at all, as a server may be reading it.
writeFileSync("dist/artery.js.new", page);
renameSync("dist/artery.js.new", "dist/artery.js");
