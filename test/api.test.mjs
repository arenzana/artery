// What an app's server can ask, and every refusal. People here are only WebSockets: nobody has to be heard for this.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { NEAR, OTHER, SECRET, pass, sign, sleep, startArtery, until } from "./lib/artery.mjs";
import { joinBare } from "./lib/bare.mjs";

let artery, hooks;
const posted = [];
const HOOK_SECRET = "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIz";
let answer = () => 204;
before(async () => {
  hooks = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const status = answer(request, body);
    posted.push({ at: Date.now(), path: request.url, headers: request.headers, body, status });
    if (status) response.writeHead(status).end();
  });
  await new Promise((done) => hooks.listen(0, "127.0.0.1", done));
  const webhook = (path) => ({ url: `http://127.0.0.1:${hooks.address().port}${path}`, secret: `whsec_${HOOK_SECRET}` });
  artery = await startArtery({
    apps: [
      { key: "demo", secret: SECRET, oldSecret: "the-old-secret-0123456789-0123456789", webhook: webhook("/demo"), maxCalls: 500 },
      { key: "other", secret: OTHER, webhook: webhook("/other"), maxPeople: 2, maxCalls: 2 },
    ],
  });
});
after(async () => {
  hooks.closeAllConnections();
  hooks.close();
  assert.equal(await artery.stop(), 0, artery.log);
});
const refused = async (reply, status, code) => {
  assert.equal(reply.status, status);
  const body = await reply.json();
  assert.equal(body.code, code);
  assert.equal(typeof body.error, "string");
};

test("only an app with its own secret, or the one it's changing, is answered", async () => {
  for (const given of [{ secret: "wrong" }, { secret: OTHER }, { key: "nobody" }, { headers: { Authorization: "" } }, { headers: { Authorization: `Basic ${SECRET}` } }, { secret: `${SECRET}x` }]) {
    const reply = await artery.api("GET", "/calls", given);
    assert.equal(reply.headers.get("www-authenticate"), "Bearer");
    await refused(reply, 401, "unauthorized");
  }
  assert.equal((await artery.api("GET", "/calls")).status, 200);
  assert.equal((await artery.api("GET", "/calls", { secret: "the-old-secret-0123456789-0123456789" })).status, 200);
  const { code } = await joinBare(artery, pass("old secret", "maya", {}, "the-old-secret-0123456789-0123456789")).catch((e) => e);
  assert.equal(code, undefined);
});

test("calls, and who's in them", async () => {
  const maya = await joinBare(artery, pass("board room é + 1", "maya", { data: { avatar: "a.png" } }));
  const again = await joinBare(artery, pass("board room é + 1", "maya"));
  const leo = await joinBare(artery, pass("board room é + 1", "user:1?#%&=", { can: ["hear"] }));
  const list = (await (await artery.api("GET", "/calls")).json()).calls.find((c) => c.call === "board room é + 1");
  assert.equal(list.people, 2);
  assert.ok(Math.abs(Date.parse(list.began) - Date.now()) < 5000);
  const path = `/calls/${encodeURIComponent("board room é + 1")}`;
  const call = await (await artery.api("GET", path)).json();
  assert.equal(call.people.length, 3);
  assert.deepEqual(call.people.map((p) => p.person).sort(), ["maya", "maya", "user:1?#%&="]);
  assert.deepEqual(call.people.find((p) => p.person !== "maya").can, ["hear"]);
  assert.deepEqual(call.people[0].tracks, []);
  // An id with every awkward character reaches the right person.
  const person = `${path}/people/${encodeURIComponent("user:1?#%&=")}`;
  const changed = await artery.api("PATCH", person, { body: { can: ["voice", "hear"] } });
  assert.deepEqual(await changed.json(), { can: ["hear", "voice"] });
  assert.deepEqual((await leo.next("can")).can, ["hear", "voice"]);
  assert.equal((await artery.api("DELETE", person)).status, 204);
  assert.equal((await leo.next("error")).code, "removed");
  assert.equal(await leo.closed, 4001);
  assert.equal((await artery.api("DELETE", path)).status, 204);
  assert.equal((await maya.next("error")).code, "ended");
  assert.equal(await again.closed, 4001);
  await refused(await artery.api("GET", path), 404, "no-call");
});

test("each thing that can't be asked is refused", async () => {
  await joinBare(artery, pass("refusals", "maya"));
  await refused(await artery.api("GET", "/calls/nobody"), 404, "no-call");
  await refused(await artery.api("DELETE", "/calls/nobody"), 404, "no-call");
  await refused(await artery.api("PATCH", "/calls/refusals/people/leo", { body: { can: [] } }), 404, "no-person");
  await refused(await artery.api("PATCH", "/calls/nobody/people/leo", { body: { can: [] } }), 404, "no-person");
  await refused(await artery.api("GET", `/calls/${"x".repeat(129)}`), 400, "bad-call");
  await refused(await artery.api("GET", "/calls/%FF"), 400, "bad-call");
  for (const id of ["a/b", "a\\b", "a.", "a ", "..", "a\nb", ""]) assert.equal((await joinBare(artery, pass(id, "maya")).catch((e) => e)).code, "pass-invalid", id);
  await refused(await artery.api("DELETE", `/calls/refusals/people/${"x".repeat(129)}`), 400, "bad-person");
  await refused(await artery.api("DELETE", `/calls/refusals/people/${"x".repeat(129)}/ruling`), 400, "bad-person");
  await refused(await artery.api("DELETE", "/calls/refusals/people/leo/ruling", { secret: OTHER }), 401, "unauthorized");
  for (const body of ["", "null", "{}", '{"can":null}', '{"can":["fly"]}', '{"can":"hear"}', '{"can":["hear"],"more":1}', '{"can":["hear"]', '{"can":["hear"],"can":[]}', "[".repeat(3000)]) {
    await refused(await artery.api("PATCH", "/calls/refusals/people/maya", { body }), 400, "bad-rights");
  }
  await refused(await artery.api("PATCH", "/calls/refusals/people/maya", { body: { can: [] }, headers: { "Content-Type": "text/plain" } }), 415, "not-json");
  assert.equal((await artery.api("PATCH", "/calls/refusals/people/maya", { body: `{"can":[${'"hear",'.repeat(2000)}"hear"]}` })).status, 413);
  await refused(await fetch(`${artery.url}/v1/apps`), 404, "not-found");
  await refused(await artery.api("POST", "/calls"), 404, "not-found");
});

test("a person who isn't there yet can be kept out, and let in again", async () => {
  const early = pass("closed", "eve");
  assert.equal((await artery.api("DELETE", "/calls/closed/people/eve")).status, 204);
  assert.equal((await joinBare(artery, early).catch((e) => e)).code, "removed");
  // A clock that's ahead makes a pass from before look newer.
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await joinBare(artery, pass("closed", "eve", { iat: now + 55, exp: now + 300 })).catch((e) => e)).code, "removed");
  assert.equal((await artery.api("DELETE", "/calls/closed/people/eve/ruling", { key: "other", secret: OTHER })).status, 204);
  assert.equal((await joinBare(artery, pass("closed", "eve")).catch((e) => e)).code, "removed");
  assert.equal((await artery.api("DELETE", "/calls/closed/people/eve/ruling")).status, 204);
  (await joinBare(artery, pass("closed", "eve"))).close();
});

test("one app can't see or touch another's calls", async () => {
  const maya = await joinBare(artery, pass("shared name", "maya"));
  const eve = await joinBare(artery, pass("shared name", "maya", { iss: "other" }, OTHER));
  assert.deepEqual(eve.joined.people, []);
  const as = { key: "other", secret: OTHER };
  assert.deepEqual((await (await artery.api("GET", "/calls", as)).json()).calls.map((c) => [c.call, c.people]), [["shared name", 1]]);
  assert.equal((await artery.api("DELETE", "/calls/shared%20name", as)).status, 204);
  assert.equal(await eve.closed, 4001);
  assert.equal((await artery.api("GET", "/calls/shared%20name")).status, 200);
  await refused(await artery.api("GET", "/calls/shared%20name", { key: "demo", secret: OTHER }), 401, "unauthorized");
  maya.close();
});

test("each app has its own limits", async () => {
  const mine = (call, sub) => joinBare(artery, pass(call, sub, { iss: "other" }, OTHER));
  const here = [await mine("one", "a"), await mine("one", "b"), await mine("two", "a")];
  assert.equal((await mine("one", "c").catch((e) => e)).code, "call-full");
  assert.equal((await mine("three", "a").catch((e) => e)).code, "too-many-calls");
  here[2].close();
  await until("room for another", () => mine("three", "a").then((it) => here.push(it), () => false));
  for (const it of here) it.close();
});

test("`/up`, the browser's file and the metrics", async () => {
  assert.equal(await (await fetch(`${artery.url}/up`)).text(), "ok");
  const script = await fetch(`${artery.url}/artery.js`);
  assert.match(script.headers.get("content-type"), /^text\/javascript/);
  assert.equal(script.headers.get("access-control-allow-origin"), "*");
  const code = await script.text();
  assert.equal(code, readFileSync(new URL("../client/dist/artery.js", import.meta.url), "utf8"));
  assert.match(code, /export \{[^}]*\bjoin\b[^}]*\};?\s*$/);
  const metrics = await (await fetch(`http://127.0.0.1:${artery.metricsPort}/metrics`)).text();
  assert.match(metrics, /^artery_calls \d+$/m);
  for (const secret of ["maya", "demo", "shared name", SECRET]) assert.ok(!metrics.includes(secret));
  assert.equal((await fetch(`${artery.url}/metrics`)).status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${artery.metricsPort}/v1/apps/demo/calls`)).status, 404);
});

test("the counts are for this machine only, unless they're wanted elsewhere, and so can the API be", { skip: NEAR === "127.0.0.1" }, async () => {
  const answers = (port) => fetch(`http://${NEAR}:${port}/up`).then(() => true, () => false);
  assert.deepEqual([await answers(artery.port), await answers(artery.metricsPort)], [true, false]);
  const other = await startArtery({ env: { LISTEN_ON: "127.0.0.1", METRICS_ON: "0.0.0.0" } });
  assert.deepEqual([await answers(other.port), await answers(other.metricsPort)], [false, true]);
  assert.equal(await other.stop(), 0);
  await assert.rejects(startArtery({ env: { METRICS_ON: "localhost" } }), /METRICS_ON must be an IPv4 address/);
});

test("webhooks tell what happened, in order, signed", async () => {
  posted.length = 0;
  const maya = await joinBare(artery, pass("hooks", "maya"));
  const leo = await joinBare(artery, pass("hooks", "leo"));
  leo.close();
  maya.close();
  const mine = () => posted.filter((p) => JSON.parse(p.body).data.call === "hooks");
  await until("six webhooks", () => mine().length === 6);
  assert.deepEqual(mine().map((p) => JSON.parse(p.body).type), ["call.began", "person.joined", "person.joined", "person.left", "person.left", "call.ended"]);
  assert.deepEqual(mine().map((p) => JSON.parse(p.body).data.count), [1, 2, 3, 4, 5, 6]);
  assert.equal(new Set(mine().map((p) => p.headers["webhook-id"])).size, 6);
  for (const { headers, body, path } of mine()) {
    assert.equal(path, "/demo");
    assert.ok(Math.abs(headers["webhook-timestamp"] - Date.now() / 1000) < 5);
    const right = createHmac("sha256", Buffer.from(HOOK_SECRET, "base64")).update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`).digest("base64");
    assert.equal(headers["webhook-signature"], `v1,${right}`);
  }
});

test("a webhook that fails is sent again with the same id, and another app's go on meanwhile", async () => {
  posted.length = 0;
  let failures = 0;
  // The first app's server fails, and then doesn't answer at all.
  answer = (request) => (request.url === "/demo" && failures < 2 ? (failures++ === 0 ? 500 : 0) : 200);
  const maya = await joinBare(artery, pass("again", "maya"));
  const eve = await joinBare(artery, pass("elsewhere", "eve", { iss: "other" }, OTHER));
  await until("the other app's webhooks", () => posted.filter((p) => p.path === "/other").length >= 2, 3000);
  await until("the retry", () => {
    const first = posted.find((p) => p.status === 500);
    return first && posted.some((p) => p.status === 200 && p.headers["webhook-id"] === first.headers["webhook-id"] && p.body === first.body && p.at - first.at >= 4500);
  }, 20_000);
  answer = () => 204;
  maya.close();
  eve.close();
});

test("nothing in the logs says who was in a call", () => {
  for (const word of ["maya", "leo", "eve", "hooks", "kitchen", SECRET, sign({}).slice(0, 20)]) assert.ok(!artery.log.includes(word), artery.log);
});
