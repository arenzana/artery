// End-to-end encryption in real browsers: what Artery passes on is worth nothing to it, swapped keys are found out, keys
// change with the company, and nobody joins without encryption by accident.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { after, before, test } from "node:test";
import { decodeHeader } from "../client/src/frames.ts";
import { Keyring } from "../client/src/keys.ts";
import { pass, sleep, startArtery, until } from "./lib/artery.mjs";
import { enter, events, hears, isTone, listen, look, openPage, sees, startBrowsers, startPages } from "./lib/browsers.mjs";
import { WRONG, announced } from "./lib/keys.mjs";
import { joinBare } from "./lib/bare.mjs";
import { startWire } from "./lib/network.mjs";

const KINDS = ["chromium", "webkit", "firefox"];
const RED = [200, 0, 0];
const open = {};
let artery, pages;
before(async () => {
  artery = await startArtery();
  pages = await startPages(artery);
  Object.assign(open, await startBrowsers());
});
after(async () => {
  await Promise.all(Object.values(open).map((browser) => browser.close()));
  pages?.close();
  if (artery) assert.equal(await artery.stop(), 0, artery.log);
});
const leaveAll = (people) => Promise.all(people.map((page) => page.context().close()));
const code = (page) => page.evaluate(() => window.call.safetyCode);
const isRed = (seen) => seen.colour.every((value, i) => Math.abs(value - RED[i]) < 60);

/** A page that decodes and records what Artery hands it, as it is, and tells of each frame's start. */
const tapped = (page) =>
  page.addInitScript(() => {
    window.taken = [];
    const Real = window.RTCRtpScriptTransform;
    const code = `onrtctransform = ({ transformer: { readable, writable } }) => readable.pipeThrough(new TransformStream({ transform(frame, on) {
      const isPicture = "getMetadata" in frame && (typeof RTCEncodedVideoFrame !== "undefined" && frame instanceof RTCEncodedVideoFrame);
      postMessage({ isPicture, size: frame.data.byteLength, start: [...new Uint8Array(frame.data.slice(0, 40))] }); on.enqueue(frame); } })).pipeTo(writable);`;
    const make = () => {
      const worker = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
      worker.onmessage = ({ data }) => window.taken.push(data);
      return worker;
    };
    // Without encryption nothing leads through a worker, so the tap is put on every receiver as it's made.
    const add = RTCPeerConnection.prototype.addTransceiver;
    RTCPeerConnection.prototype.addTransceiver = function (what, how) {
      const made = add.call(this, what, how);
      if (window.isPlain && how.direction === "recvonly") made.receiver.transform = new Real(make(), {});
      return made;
    };
    window.RTCRtpScriptTransform = function (worker, options) { return new Real(options.way === "in" ? make() : worker, options); };
  });
const taken = (page) => page.evaluate(() => window.taken);
/** The key and number that each recorded frame says it has. Chromium makes some of its own that are empty. */
const headers = (frames) => frames.filter(({ size }) => size > 0).map(({ isPicture, start }) => {
  const clear = !isPicture ? 0 : (start[0] & 1) === 0 ? 10 : 3;
  const { key, counter } = decodeHeader(Uint8Array.from(start.slice(clear)));
  return { turn: Number(key >> 2n), kind: Number(key & 3n), counter: Number(counter) };
});

/** Played as sound, what's encrypted is noise, whose peak is now and then a clear one. All that were seen lay below 700 Hz. */
const TONE = 2600;
for (const kind of KINDS) {
  test(`what Artery passes on gives neither the tone nor the picture, played in ${kind}`, async () => {
    const maya = await openPage(open[kind], pages);
    await enter(maya, `tap ${kind}`, "maya", { frequency: TONE });
    await maya.evaluate(() => window.film("rgb(200 0 0)"));
    const friend = await openPage(open.chromium, pages);
    await enter(friend, `tap ${kind}`, "friend");
    const spy = await openPage(open[kind], pages, { prepare: tapped });
    await enter(spy, `tap ${kind}`, "spy");
    await spy.evaluate(() => window.hang(320));
    await friend.evaluate(() => window.hang(320));
    await Promise.all([hears(friend, { maya: TONE }), sees(friend, { maya: RED })]);
    await until("the spy has both", async () => { const all = await taken(spy); return all.filter((f) => f.isPicture).length > 20 && all.filter((f) => !f.isPicture).length > 50; }, 30_000);
    for (let i = 0; i < 6; i++) {
      for (const heard of await listen(spy)) assert.ok(!isTone(heard, TONE), `heard ${JSON.stringify(heard)}`);
      for (const seen of await look(spy)) assert.ok(!isRed(seen), `saw ${JSON.stringify(seen)}`);
    }
    const all = headers(await taken(spy));
    assert.deepEqual([...new Set(all.map((h) => h.kind))].sort(), [0, 1]);
    assert.equal(new Set(all.map((h) => `${h.turn}/${h.kind}/${h.counter}`)).size, all.length, "no key and number came twice");
    await leaveAll([maya, friend, spy]);
  });

  test(`the same spy in ${kind} does hear and see a call without the encryption, so it would have noticed`, async () => {
    const options = { encryption: "transport" };
    const maya = await openPage(open[kind], pages);
    await enter(maya, `plain ${kind}`, "maya", { frequency: TONE, options });
    await maya.evaluate(() => window.film("rgb(200 0 0)"));
    const spy = await openPage(open[kind], pages, { prepare: tapped });
    await spy.evaluate(() => { window.isPlain = true; });
    await enter(spy, `plain ${kind}`, "spy", { options });
    assert.equal(await code(spy), undefined);
    await until("both tracks", () => spy.evaluate(() => window.call.people[0]?.tracks.length === 2));
    await spy.evaluate(() => window.hang(320));
    await Promise.all([hears(spy, { maya: TONE }), sees(spy, { maya: RED })]);
    await until("the tap has both", async () => { const all = await taken(spy); return all.some((f) => f.isPicture) && all.some((f) => !f.isPicture); });
    await leaveAll([maya, spy]);
  });
}

test("everybody has the same safety code, which changes when somebody comes or leaves", async () => {
  const people = [];
  const codes = [];
  for (const [i, kind] of KINDS.entries()) {
    const page = await openPage(open[kind], pages);
    await enter(page, "code", `p${i}`, { frequency: 500 + i * 200 });
    people.push(page);
    codes.push(await until("one code", async () => { const all = await Promise.all(people.map(code)); return new Set(all).size === 1 && all[0]; }));
    assert.match(codes.at(-1), /^(\d{5} ){11}\d{5}$/);
  }
  assert.equal(new Set(codes).size, 3);
  assert.deepEqual((await events(people[0], "safety-code")).map((e) => e.safetyCode).slice(-2), codes.slice(1));
  await people.pop().context().close();
  await until("the code of two again", async () => (await Promise.all(people.map(code))).every((c) => c === codes[1]));
  await leaveAll(people);
});

test("whoever comes or leaves changes the key that's sent with, and the call goes on", async () => {
  const maya = await openPage(open.chromium, pages);
  await enter(maya, "turns", "maya", { frequency: 700 });
  const spy = await openPage(open.chromium, pages, { prepare: tapped });
  await enter(spy, "turns", "spy");
  const newest = async () => headers(await taken(spy)).at(-1)?.turn;
  const first = await until("frames", newest);
  const leo = await openPage(open.webkit, pages);
  await enter(leo, "turns", "leo", { frequency: 1100 });
  await hears(leo, { maya: 700 });
  const second = await until("a new key when Leo comes", async () => { const turn = await newest(); return turn > first && turn; });
  await leo.context().close();
  await until("a new key when Leo leaves", async () => (await newest()) > second);
  const ada = await openPage(open.firefox, pages);
  await enter(ada, "turns", "ada", { frequency: 1500 });
  await hears(ada, { maya: 700 });
  await hears(maya, { ada: 1500 });
  await leaveAll([maya, spy, ada]);
});

test("somebody whose keys can't be used, vouched for or not, is refused, and the others go on", async () => {
  const place = (person) => ({ app: "demo", call: "unusable", person });
  const [maya, leo] = [await openPage(open.chromium, pages), await openPage(open.webkit, pages)];
  await enterVouched(maya, "unusable", "maya", 700);
  await enterVouched(leo, "unusable", "leo", 1100);
  await hears(leo, { maya: 700 });
  for (const [i, wrong] of WRONG.entries()) {
    const keys = await announced(place(`eve${i}`), { wrong, vouch: vouchFor("unusable", `eve${i}`) });
    const eve = await joinBare(artery, undefined, { type: "join", pass: pass("unusable", `eve${i}`), keys });
    await until(`${wrong}: refused`, async () => (await events(maya, "refused")).some((e) => e.id === `eve${i}` && e.reason === "malformed"));
    eve.close();
  }
  assert.deepEqual(await maya.evaluate(() => window.call.people.map((p) => p.id)), ["leo"]);
  // Somebody good who comes after them still gets everyone's keys.
  const ada = await openPage(open.firefox, pages);
  await enterVouched(ada, "unusable", "ada", 1500);
  await Promise.all([hears(ada, { maya: 700, leo: 1100 }), hears(maya, { leo: 1100, ada: 1500 })]);
  assert.deepEqual([...(await events(maya, "end")), ...(await events(leo, "end"))], []);
  await leaveAll([maya, leo, ada]);
});

test("nobody who leaves can open more than two seconds of what follows, though others left just before", async () => {
  // An Artery that never says that it passed a key on, so that each takes as long as it can.
  const locked = [];
  const mute = (page) => page.routeWebSocket(/\/v1\//, (near) => {
    const far = near.connectToServer();
    near.onMessage((data) => {
      const message = JSON.parse(data);
      if (message.type === "keys") locked.push({ number: message.number, to: message.boxes.map((box) => box.to) });
      far.send(data);
    });
    far.onMessage((data) => { if (JSON.parse(data).type !== "keys-sent") near.send(data); });
  });
  const maya = await openPage(open.chromium, pages, { prepare: mute });
  await enter(maya, "leavers", "maya", { frequency: 700 });
  const spy = await openPage(open.chromium, pages, { prepare: tapped });
  await enter(spy, "leavers", "spy");
  const leavers = [];
  for (const name of ["ada", "eve", "leo"]) {
    const person = name;
    leavers.push(await joinBare(artery, undefined, { type: "join", pass: pass("leavers", person), keys: await announced({ app: "demo", call: "leavers", person }) }));
  }
  const newest = async () => headers(await taken(spy)).at(-1)?.turn;
  const device = leavers.map((it) => it.joined.device);
  await until("everybody's key is used", async () => { const all = locked.find((it) => device.every((d) => it.to.includes(d))); return all && (await newest()) >= all.number; });
  const left = [];
  for (const it of leavers) { left.push(Date.now()); it.close(); await sleep(400); }
  for (const [i, at] of left.entries()) {
    // The last key that was locked for them, and when something newer was in use.
    await until("a key without them", async () => (await newest()) > Math.max(...locked.filter((it) => it.to.includes(device[i])).map((it) => it.number)));
    const after = Date.now() - at;
    console.log(`    leaver ${i + 1} could open what was sent for ${after} ms`);
    assert.ok(after < 2800, `${after} ms`);
  }
  await leaveAll([maya, spy]);
});

test("no key and number come twice, over a connection that's cut and a reload", async (t) => {
  const wire = await startWire(artery.port);
  t.after(() => wire.close());
  const maya = await openPage(open.chromium, pages, { server: wire.url });
  await enter(maya, "again", "maya", { frequency: 700 });
  const friend = await openPage(open.webkit, pages);
  await enter(friend, "again", "friend");
  const spy = await openPage(open.chromium, pages, { prepare: tapped });
  await enter(spy, "again", "spy");
  await hears(friend, { maya: 700 });
  const before = await code(friend);
  wire.cut();
  await until("back", async () => (await events(maya, "state")).filter((e) => e.state === "connected").length > 0 && (await maya.evaluate(() => window.call.state)) === "connected");
  await hears(friend, { maya: 700 });
  assert.equal(await code(friend), before, "the same person with the same keys");
  await maya.reload();
  await maya.waitForFunction(() => window.ready);
  await maya.click("#go");
  await enter(maya, "again", "maya", { frequency: 900 });
  await hears(friend, { maya: 900 });
  assert.notEqual(await code(friend), before, "a page that's loaded again has new keys");
  // After a reload the key numbers begin again, with other keys, so what's compared is the whole start of each frame.
  const all = await until("enough frames", async () => { const some = await taken(spy); return some.length > 200 && some; });
  assert.equal(new Set(all.map((f) => f.start.join())).size, all.length);
  await leaveAll([maya, friend, spy]);
});

/** An Artery that gives everyone keys of its own in place of the others'. */
function swapping(call) {
  const own = new Map();
  const mine = async (person, keys) => {
    if (!own.has(person)) own.set(person, await Keyring.make({ app: "demo", call, person }));
    return own.get(person).announce(keys.split("~")[4]);
  };
  return (page) => page.routeWebSocket(/\/v1\//, (near) => {
    const far = near.connectToServer();
    let order = Promise.resolve();
    far.onMessage((data) => (order = order.then(async () => {
      const message = JSON.parse(data);
      for (const person of [...(message.people ?? []), ...(message.person ? [message.person] : [])]) if (person.keys) person.keys = await mine(person.id, person.keys);
      near.send(JSON.stringify(message));
    })));
  });
}

const app = generateKeyPairSync("ed25519");
const vouchers = [app.publicKey.export({ format: "jwk" })];
const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
/** What an app's server does once it knows who's asking. */
const vouchFor = (call, sub) => (keys) => {
  const body = `${part({ alg: "EdDSA", typ: "JWT" })}.${part({ iss: "demo", call, sub, keys, exp: Math.floor(Date.now() / 1000) + 300 })}`;
  return `${body}.${sign(null, Buffer.from(body), app.privateKey).toString("base64url")}`;
};
async function enterVouched(page, call, person, frequency) {
  await page.exposeFunction("askServer", vouchFor(call, person));
  await page.evaluate(([pass, keys]) => window.enter(pass, { vouch: { keys, ask: (identity) => window.askServer(identity) } }), [pass(call, person), vouchers]);
  await page.evaluate((f) => window.speak(f), frequency);
}

for (const kind of KINDS) {
  test(`keys that Artery swapped give another safety code in ${kind}, and nobody is played`, async () => {
    const maya = await openPage(open[kind], pages, { prepare: swapping(`swap ${kind}`) });
    await enter(maya, `swap ${kind}`, "maya", { frequency: 700 });
    const leo = await openPage(open.chromium, pages);
    await enter(leo, `swap ${kind}`, "leo", { frequency: 1100 });
    await until("Maya sees somebody", () => maya.evaluate(() => window.call.people.length === 1));
    const both = await until("two codes", async () => { const all = [await code(maya), await code(leo)]; return all.every(Boolean) && all; });
    assert.notEqual(both[0], both[1]);
    await sleep(1500);
    // This Artery doesn't pass on what it hears, though it could: that's what the code is for.
    for (const page of [maya, leo]) assert.ok((await listen(page)).every((heard) => !isTone(heard, 700) && !isTone(heard, 1100)));
    await leaveAll([maya, leo]);
  });

  test(`where the app's server vouches for keys, ${kind} takes the real ones and refuses swapped ones`, async () => {
    const [maya, leo] = [await openPage(open[kind], pages), await openPage(open.webkit, pages)];
    await enterVouched(maya, `vouched ${kind}`, "maya", 700);
    await enterVouched(leo, `vouched ${kind}`, "leo", 1100);
    await Promise.all([hears(maya, { leo: 1100 }), hears(leo, { maya: 700 })]);
    const fooled = await openPage(open[kind], pages, { prepare: swapping(`vouched ${kind}`) });
    await enterVouched(fooled, `vouched ${kind}`, "ada", 1500);
    const refused = await until("both are refused", async () => { const all = await fooled.evaluate(() => window.call.refused); return all.length === 2 && all; });
    assert.deepEqual(refused.map((e) => [e.id, e.reason]).sort(), [["leo", "unvouched"], ["maya", "unvouched"]]);
    assert.deepEqual(await fooled.evaluate(() => window.call.people.map((p) => p.id)), []);
    // Somebody whose keys nobody vouched for isn't let in by the others either.
    const stranger = await openPage(open.chromium, pages);
    await enter(stranger, `vouched ${kind}`, "stranger", { frequency: 1900 });
    await until("Maya refuses the stranger", async () => (await events(maya, "refused")).some((e) => e.id === "stranger" && e.reason === "unvouched"));
    await sleep(1000);
    assert.ok((await listen(stranger)).every((heard) => !isTone(heard, 700) && !isTone(heard, 1100)));
    await stranger.context().close();
    await until("the stranger is forgotten", () => maya.evaluate(() => window.call.refused.length === 0));
    // Ada trusts nobody here, so nobody has a key of hers. The call of the others goes on.
    const heard = await listen(maya);
    assert.ok(isTone(heard.find((h) => h.person === "leo"), 1100) && !isTone(heard.find((h) => h.person === "ada"), 1500), JSON.stringify(heard));
    await leaveAll([maya, leo, fooled]);
  });
}

for (const kind of KINDS) {
  test(`${kind} doesn't join when it can't encrypt, says why, and never even connects`, async () => {
    const ways = {
      "no RTCRtpScriptTransform": () => { delete window.RTCRtpScriptTransform; },
      "no Ed25519": () => { const Real = window.Blob; window.Blob = function (parts, options) { return new Real(["crypto.subtle.generateKey = async () => { throw new DOMException('no Ed25519 here', 'NotSupportedError'); };", ...parts], options); }; },
      "no workers": () => { window.Worker = function () { throw new Error("workers are off"); }; },
    };
    for (const [name, prepare] of Object.entries(ways)) {
      const page = await openPage(open[kind], pages, { prepare: (it) => it.addInitScript(prepare) });
      let sockets = 0;
      page.on("websocket", () => sockets++);
      const failure = await page.evaluate((pass) => window.enter(pass).then(() => "joined", (error) => ({ code: error.code, message: error.message })), pass("unable", "maya"));
      assert.equal(failure.code, "encryption-unsupported", name);
      assert.match(failure.message, /^This browser can't encrypt the call end to end: ./, name);
      assert.equal(sockets, 0, name);
      await page.context().close();
    }
  });
}

test("a page whose policy forbids the worker fails with that reason", async (t) => {
  const strict = await startPages(artery, { "Content-Security-Policy": "worker-src 'self'" });
  t.after(() => strict.close());
  for (const kind of KINDS) {
    const page = await openPage(open[kind], strict);
    const failure = await page.evaluate((pass) => window.enter(pass).then(() => "joined", (error) => ({ code: error.code, message: error.message })), pass("policy", "maya"));
    assert.equal(failure.code, "encryption-unsupported", kind);
    await page.context().close();
  }
});

test("a new key that can't be made ends the call, rather than going on with the old one", async () => {
  const breaks = (it) => it.addInitScript(() => {
    const Real = window.Blob;
    window.Blob = function (parts, options) { return new Real(["{ const real = crypto.getRandomValues.bind(crypto); self.onbreak = false; addEventListener('message', ({ data }) => { if (data === 'break') self.onbreak = true; }); crypto.getRandomValues = (into) => { if (self.onbreak) throw new Error('out of luck'); return real(into); }; }", ...parts], options); };
    const Work = window.Worker;
    window.Worker = class extends Work { constructor(...given) { super(...given); window.lastWorker = this; } };
  });
  const maya = await openPage(open.chromium, pages, { prepare: breaks });
  await enter(maya, "luck", "maya", { frequency: 700 });
  const leo = await openPage(open.webkit, pages);
  await enter(leo, "luck", "leo");
  await hears(leo, { maya: 700 });
  await maya.evaluate(() => window.lastWorker.postMessage("break"));
  await leo.context().close();
  assert.equal((await until("the end", async () => (await events(maya, "end"))[0])).code, "encryption-failed");
  await maya.context().close();
});

/** Keeps hold of the workers that a page starts, and puts `code` before theirs. */
const withWorker = (code = "") => (it) => it.addInitScript((code) => {
  const Real = window.Blob;
  window.Blob = function (parts, options) { return new Real([code, ...parts], options); };
  const Work = window.Worker;
  window.workers = [];
  window.Worker = class extends Work {
    constructor(...given) { super(...given); this.isEnded = false; window.workers.push(this); }
    terminate() { this.isEnded = true; super.terminate(); }
  };
}, code);

for (const kind of KINDS) {
  test(`a worker or a way through it that breaks in ${kind} ends the call, and one that's only closed doesn't`, async () => {
    const ways = {
      "an error in it": "addEventListener('message', ({ data }) => { if (data === 'break') setTimeout(() => { throw new Error('broken'); }); });",
      "a way through it": "{ let isBroken = false; addEventListener('message', ({ data }) => { if (data === 'break') isBroken = true; }); const real = TransformStreamDefaultController.prototype.enqueue; TransformStreamDefaultController.prototype.enqueue = function (it) { if (isBroken) throw new Error('broken'); return real.call(this, it); }; }",
    };
    const friend = await openPage(open.chromium, pages);
    await enter(friend, `broken ${kind}`, "friend", { frequency: 1100 });
    for (const [name, code] of Object.entries(ways)) {
      const maya = await openPage(open[kind], pages, { prepare: withWorker(code) });
      await enter(maya, `broken ${kind}`, "maya", { frequency: 700 });
      await hears(maya, { friend: 1100 });
      // Things that end as they should aren't failures.
      await maya.evaluate(() => window.call.voice.off());
      await maya.evaluate(() => window.speak(800));
      await hears(friend, { maya: 800 });
      assert.deepEqual(await events(maya, "end"), []);
      await maya.evaluate(() => window.workers[0].postMessage("break"));
      assert.equal((await until(`${name}: the end`, async () => (await events(maya, "end"))[0], 5000)).code, "encryption-failed", name);
      assert.ok(await maya.evaluate(() => window.workers[0].isEnded));
      await maya.context().close();
      await until("gone", async () => (await friend.evaluate(() => window.call.people.length)) === 0);
    }
    await friend.context().close();
  });
}

/** An Artery whose places are always gone when somebody comes back, so that everything starts over. `cut` breaks the connection. */
const forgetful = (sockets) => (page) => page.routeWebSocket(/\/v1\//, (near) => {
  const far = near.connectToServer();
  near.onMessage((data) => far.send(data.startsWith('{"type":"resume"') ? '{"type":"resume","token":"gone"}' : data));
  sockets.push({ cut: () => { near.close({ code: 3001 }); far.close({ code: 1000 }); } });
});

test("what the worker keeps doesn't grow with each new connection", async () => {
  const sockets = [];
  const maya = await openPage(open.chromium, pages, { prepare: forgetful(sockets) });
  await enter(maya, "keeps", "maya", { frequency: 700 });
  const friend = await openPage(open.webkit, pages);
  await enter(friend, "keeps", "friend", { frequency: 1100 });
  await friend.evaluate(() => window.film("rgb(200 0 0)"));
  await hears(maya, { friend: 1100 });
  await until("both", () => maya.evaluate(() => window.call.people[0]?.tracks.length === 2));
  const kept = () => maya.evaluate(async () => { const { seats, pictures } = await window.call._counts(); return { seats, pictures }; });
  const before = await kept();
  for (let i = 0; i < 4; i++) {
    const peers = await maya.evaluate(() => window.peers.length);
    sockets.at(-1).cut();
    await until("another connection", async () => (await maya.evaluate(() => window.peers.length)) > peers);
    await until("connected", async () => (await maya.evaluate(() => window.call.state)) === "connected" && (await maya.evaluate(() => window.call.people[0]?.tracks.length === 2)));
  }
  await hears(maya, { friend: 1100 });
  assert.deepEqual(await kept(), before);
  await leaveAll([maya, friend]);
});

test("somebody who was met over a connection that broke, and was gone after it, gets no keys", async () => {
  // Artery says who's here, and the connection breaks while the page still looks at their keys. By the next one they've left.
  const ghost = await announced({ app: "demo", call: "ghosts", person: "ghost" });
  const locked = [];
  let connections = 0;
  const haunted = (page) => page.routeWebSocket(/\/v1\//, (near) => {
    const far = near.connectToServer();
    const isFirst = connections++ === 0;
    near.onMessage((data) => {
      const message = JSON.parse(data);
      if (message.type === "keys") locked.push(...message.boxes.map((box) => box.to));
      far.send(data);
    });
    far.onMessage((data) => {
      near.send(data);
      if (!isFirst || JSON.parse(data).type !== "answer") return;
      near.send(JSON.stringify({ type: "join", person: { device: "ghost", id: "ghost", keys: ghost, tracks: [] } }));
      near.close({ code: 3001 });
      far.close({ code: 3001 });
    });
  });
  const maya = await openPage(open.chromium, pages, { prepare: haunted });
  await enter(maya, "ghosts", "maya", { frequency: 700 });
  const friend = await openPage(open.webkit, pages);
  await enter(friend, "ghosts", "friend");
  await until("back", async () => connections > 1 && (await maya.evaluate(() => window.call.state)) === "connected");
  await hears(friend, { maya: 700 });
  const same = await until("the same code", async () => (await code(maya)) === (await code(friend)));
  assert.ok(same);
  assert.ok(locked.length > 0 && !locked.includes("ghost"), locked.join());
  await leaveAll([maya, friend]);
});

test("one with the encryption and one without don't end up in the same call", async () => {
  const attempt = (page, call, options) => page.evaluate(([pass, options]) => window.enter(pass, options).then(() => "joined", (error) => error.code), [pass(call, "leo"), options]);
  for (const [call, first, second] of [["sealed first", {}, { encryption: "transport" }], ["plain first", { encryption: "transport" }, {}]]) {
    const [maya, leo] = [await openPage(open.chromium, pages), await openPage(open.webkit, pages)];
    await enter(maya, call, "maya", { options: first });
    assert.equal(await attempt(leo, call, second), "other-encryption");
    assert.equal(await attempt(leo, call, { encryption: "none" }), "bad-option");
    assert.equal(await attempt(leo, call, first), "joined");
    await leaveAll([maya, leo]);
  }
});
