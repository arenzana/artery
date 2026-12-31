// Runs the code in the documents, as somebody following them would.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Keyring } from "../client/src/keys.ts";
import { SECRET, freePort, root, sign, startArtery, until } from "./lib/artery.mjs";
import { joinBare } from "./lib/bare.mjs";
import { startBrowsers } from "./lib/browsers.mjs";

const page = (name) => readFileSync(join(root, "docs", name), "utf8");
/** The blocks of code of a language on a page. */
const code = (name, language) => [...page(name).matchAll(new RegExp(`^\`\`\`${language}\\n(.*?)^\`\`\``, "gms"))].map((m) => m[1]);
const folder = mkdtempSync(join(tmpdir(), "artery-docs-"));
const ending = [];
after(async () => { for (const end of ending.reverse()) await end(); });
const now = () => Math.floor(Date.now() / 1000);
const claims = () => ({ iss: "demo", call: "kitchen", sub: "user-42", name: "Maya é", can: ["hear"], iat: now(), exp: now() + 300 });

test("a pass signed as passes.md says is let in, in JavaScript, Python and Go", async () => {
  const artery = await startArtery();
  ending.push(() => artery.stop());
  const { signPass } = await import(`data:text/javascript,${encodeURIComponent(code("passes.md", "js")[0])}`);
  writeFileSync(join(folder, "sign.py"), `${code("passes.md", "python")[0]}\nimport sys\nprint(sign_pass(json.loads(sys.argv[1]), sys.argv[2]))\n`);
  writeFileSync(join(folder, "sign.go"), `package main\nimport ("crypto/hmac"; "crypto/sha256"; "encoding/base64"; "encoding/json"; "fmt"; "os")\n${code("passes.md", "go")[0]}\nfunc main() { var c map[string]any; _ = json.Unmarshal([]byte(os.Args[1]), &c); for _, k := range []string{"iat", "exp"} { c[k] = int64(c[k].(float64)) }; p, _ := SignPass(c, os.Args[2]); fmt.Println(p) }\n`);
  const text = JSON.stringify(claims());
  const passes = {
    js: signPass(claims(), SECRET),
    python: execFileSync("python3", [join(folder, "sign.py"), text, SECRET]).toString().trim(),
    go: execFileSync("go", ["run", join(folder, "sign.go"), text, SECRET]).toString().trim(),
  };
  for (const [language, pass] of Object.entries(passes)) {
    const it = await joinBare(artery, pass);
    assert.deepEqual(it.joined.can, ["hear"], language);
    it.close();
  }
});

test("the request of api.md lets somebody back in", async () => {
  const artery = await startArtery();
  ending.push(() => artery.stop());
  assert.equal((await artery.api("DELETE", "/calls/kitchen/people/user-42")).status, 204);
  const enter = () => joinBare(artery, sign(claims())).then((it) => { it.close(); return "in"; }, (error) => error.code);
  assert.equal(await enter(), "removed");
  const forget = new Function("artery", "key", "secret", "call", "person", `return (async () => { ${code("api.md", "js").find((it) => it.includes("/ruling"))} })();`);
  await forget(artery.url, "demo", SECRET, "kitchen", "user-42");
  assert.equal(await enter(), "in");
});

test("the example of getting-started.md lets two windows talk", async () => {
  const artery = await startArtery();
  ending.push(() => artery.stop());
  const port = await freePort();
  writeFileSync(join(folder, "apps.json"), JSON.stringify({ apps: [{ key: "demo", secret: SECRET }] }));
  writeFileSync(join(folder, "server.mjs"), code("getting-started.md", "js")[0].replace("3000", port));
  writeFileSync(join(folder, "index.html"), code("getting-started.md", "html")[0].replace("http://localhost:7880", artery.url));
  const server = spawn(process.execPath, ["server.mjs"], { cwd: folder, stdio: "ignore" });
  ending.push(() => server.kill());
  const { chromium: browser } = await startBrowsers(["chromium"]);
  ending.push(() => browser.close());
  const url = `http://localhost:${port}/`;
  await until("the example's server", () => fetch(url).then((r) => r.ok, () => false));
  const windows = await Promise.all([0, 1].map(async () => {
    const it = await (await browser.newContext({ permissions: ["microphone"] })).newPage();
    await it.goto(url);
    return it;
  }));
  for (const it of windows) await it.click("button");
  for (const it of windows) {
    await it.waitForSelector("li:has-text('Guest')");
    await it.waitForFunction(() => { const sound = document.querySelector("audio"); return sound && !sound.paused && sound.currentTime > 0.5; });
  }
});

test("a token signed as encryption.md says vouches for keys, for that person alone", async () => {
  const { vouch } = await import(`data:text/javascript,${encodeURIComponent(code("encryption.md", "js")[1])}`);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const place = { app: "demo", call: "kitchen", person: "maya" };
  const maya = await Keyring.make(place);
  const leo = await Keyring.make({ ...place, person: "leo" }, [publicKey.export({ format: "jwk" })]);
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  await assert.rejects(leo.meet("d", "maya", await maya.announce(vouch({ ...place, person: "eve", identity: maya.identity, privateKey: pem }))));
  await leo.meet("d", "maya", await maya.announce(vouch({ ...place, identity: maya.identity, privateKey: pem })));
});

test("the example of guides.md knows a webhook of Artery's from another", async () => {
  const { isFromArtery } = await import(`data:text/javascript,${encodeURIComponent(code("guides.md", "js")[0])}`);
  const secret = `whsec_${Buffer.from("0123456789abcdef01234567").toString("base64")}`;
  const body = '{"type":"call.began"}';
  const time = String(now());
  const right = createHmac("sha256", "0123456789abcdef01234567").update(`msg_1.${time}.${body}`).digest("base64");
  const headers = { "webhook-id": "msg_1", "webhook-timestamp": time, "webhook-signature": `v1,${right}` };
  assert.equal(isFromArtery(headers, body, secret), true);
  assert.equal(isFromArtery(headers, `${body} `, secret), false);
  assert.equal(isFromArtery({ ...headers, "webhook-timestamp": String(now() - 400) }, body, secret), false);
});

test("every link between the documents leads somewhere", async () => {
  const { existsSync, readdirSync } = await import("node:fs");
  const slug = (title) => title.toLowerCase().replace(/[`*]/g, "").replace(/[^\p{L}\p{N} _-]/gu, "").trim().replace(/ /g, "-");
  for (const [folder, name] of [["", "README.md"], ["", "AGENTS.md"], ...readdirSync(join(root, "docs")).map((n) => ["docs", n])]) {
    for (const [, target, anchor] of readFileSync(join(root, folder, name), "utf8").matchAll(/\]\((?!https?:)([^)#\s]*)(?:#([^)]+))?\)/g)) {
      const file = target ? join(root, folder, target) : join(root, folder, name);
      assert.ok(existsSync(file), `${name}: ${target}`);
      if (!anchor) continue;
      const text = readFileSync(file, "utf8");
      const found = [...text.matchAll(/^#+ (.*)$/gm)].some(([, title]) => slug(title) === anchor) || text.includes(`id="${anchor}"`);
      assert.ok(found, `${name}: #${anchor}`);
    }
  }
});
