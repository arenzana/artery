// Calls between real browsers. Each person's voice is a tone of its own, and what the others hear is measured.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { pass, sleep, startArtery, until } from "./lib/artery.mjs";
import { enter, events, hears, hearsNothingOf, isTone, startBrowsers, listen, openPage, startPages, state } from "./lib/browsers.mjs";

const tone = (i) => 400 + i * 230;
const open = {};
let artery;
let pages;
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
/** Everyone joins with a tone, and is heard by all the others. */
async function gather(call, browsers, more = {}) {
  const people = [];
  for (const [i, kind] of browsers.entries()) {
    const page = await openPage(open[kind], pages, more);
    await enter(page, call, `p${i}`, { frequency: tone(i) });
    people.push(page);
  }
  return people;
}
const others = (n, me) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, tone(i)]).filter((_, i) => i !== me));

for (const [name, kinds] of [
  ["two in Chromium", ["chromium", "chromium"]],
  ["two in WebKit", ["webkit", "webkit"]],
  ["two in Firefox", ["firefox", "firefox"]],
  ["Chromium with WebKit", ["chromium", "webkit"]],
  ["Firefox with Chromium", ["firefox", "chromium"]],
  ["Firefox with WebKit", ["firefox", "webkit"]],
  ["five, mixed", ["chromium", "webkit", "firefox", "webkit", "chromium"]],
  ["ten, mixed", Array.from({ length: 10 }, (_, i) => ["chromium", "firefox", "webkit"][i % 3])],
]) {
  test(`${name}: everyone hears everyone else, each at their own tone`, async () => {
    const people = await gather(name, kinds);
    await Promise.all(people.map((page, i) => hears(page, others(kinds.length, i), 40_000)));
    for (const page of people) assert.deepEqual(page.errors, []);
    await leaveAll(people);
  });
}

test("somebody who joins late hears those who were already there, and one who hasn't a voice yet is there too", async () => {
  const people = await gather("late", ["chromium", "chromium"]);
  await hears(people[0], others(2, 0));
  await sleep(2000);
  const late = await openPage(open.webkit, pages);
  assert.deepEqual((await enter(late, "late", "late")).sort(), ["p0", "p1"]);
  await hears(late, { p0: tone(0), p1: tone(1) });
  assert.equal((await events(people[0], "join")).at(-1).person, "late");
  await late.evaluate((f) => window.speak(f), 3000);
  await hears(people[0], { p1: tone(1), late: 3000 });
  await leaveAll([...people, late]);
});

test("a page that's reloaded leaves, comes back and is heard again", async () => {
  const people = await gather("reload", ["firefox", "webkit"]);
  await hears(people[1], others(2, 1));
  await people[0].reload();
  await until("p0 left", async () => (await events(people[1], "leave")).length === 1);
  await people[0].waitForFunction(() => window.ready);
  await people[0].click("#go");
  await enter(people[0], "reload", "p0", { frequency: 2500 });
  await hears(people[1], { p0: 2500 });
  await hears(people[0], { p1: tone(1) });
  await leaveAll(people);
});

test("one who leaves in the middle of a sentence is gone at once, and the rest go on", async () => {
  const people = await gather("leaving", ["chromium", "webkit", "firefox"]);
  await Promise.all(people.map((page, i) => hears(page, others(3, i))));
  const began = Date.now();
  await people[1].evaluate(() => window.call.leave());
  await until("they left", async () => (await events(people[0], "leave")).some((e) => e.person === "p1"), 2000);
  assert.ok(Date.now() - began < 2000);
  await hears(people[0], { p2: tone(2) });
  await hears(people[2], { p0: tone(0) });
  assert.equal(await state(people[1]), "ended");
  assert.equal(await people[1].evaluate(() => window.call.voice.track), undefined);
  await leaveAll(people);
});

test("mute silences somebody for everyone, says so, and gives their voice back", async () => {
  const people = await gather("mute", ["chromium", "firefox"]);
  await hears(people[1], others(2, 1));
  await until("speaking", async () => (await events(people[1], "speaking")).some((e) => e.person === "p0" && e.speaking));
  await people[0].evaluate(() => window.call.voice.mute());
  await hearsNothingOf(people[1], "p0");
  assert.equal((await events(people[1], "mute")).at(-1).muted, true);
  await until("not speaking", async () => (await events(people[1], "speaking")).at(-1).speaking === false);
  await people[0].evaluate(() => window.call.voice.mute(false));
  await hears(people[1], others(2, 1));
  await leaveAll(people);
});

test("a voice that stops and starts again is a new track", async () => {
  const people = await gather("again", ["firefox", "webkit"]);
  await hears(people[1], others(2, 1));
  await people[0].evaluate(() => window.call.voice.off());
  await until("untrack", async () => (await events(people[1], "untrack")).length === 1);
  await hears(people[1], {});
  await people[0].evaluate((f) => window.speak(f), 1900);
  await hears(people[1], { p0: 1900 });
  await leaveAll(people);
});

test("listeners hear, and can't send, whatever their page tries", async () => {
  const [speaker] = await gather("listeners", ["chromium"]);
  const listener = await openPage(open.webkit, pages);
  await enter(listener, "listeners", "listener", { claims: { can: ["hear"] } });
  await hears(listener, { p0: tone(0) });
  const refused = await listener.evaluate(() => window.speak(3000).catch((error) => error.code));
  assert.equal(refused, "not-allowed");
  // A page that ignores its own rights: it's the server that says no.
  const tried = await listener.evaluate(async () => {
    Object.defineProperty(window.call, "can", { value: ["hear", "voice"] });
    return window.speak(3000).catch((error) => error.code);
  });
  assert.equal(tried, "not-allowed");
  await sleep(1500);
  await hears(speaker, {});
  assert.equal((await events(speaker, "track")).length, 0);
  await leaveAll([speaker, listener]);
});

test("one person on two devices is one person, who doesn't hear themselves", async () => {
  const phone = await openPage(open.webkit, pages);
  const laptop = await openPage(open.chromium, pages);
  const friend = await openPage(open.chromium, pages);
  await enter(friend, "devices", "friend", { frequency: 500 });
  await enter(phone, "devices", "maya", { frequency: 1000 });
  await enter(laptop, "devices", "maya", { frequency: 2000 });
  await until("both devices are heard", async () => {
    const heard = (await listen(friend)).filter((h) => h.person === "maya");
    return heard.length === 2 && [1000, 2000].every((f) => heard.some((h) => isTone(h, f)));
  });
  await hears(phone, { friend: 500 });
  await hears(laptop, { friend: 500 });
  assert.equal((await events(friend, "join")).length, 1);
  await phone.evaluate(() => window.call.leave());
  await hears(friend, { maya: 2000 });
  assert.equal((await events(friend, "leave")).length, 0);
  await leaveAll([phone, laptop, friend]);
});

test("rights that are taken during a call stop a voice, and come back when they're given", async () => {
  const people = await gather("rights", ["chromium", "firefox"]);
  await hears(people[1], others(2, 1));
  assert.equal((await artery.api("PATCH", "/calls/rights/people/p0", { body: { can: ["hear"] } })).status, 200);
  await until("untrack", async () => (await events(people[1], "untrack")).length === 1);
  await until("told", async () => (await events(people[0], "can")).at(-1)?.can.join() === "hear");
  await hears(people[0], { p1: tone(1) });
  assert.equal((await artery.api("PATCH", "/calls/rights/people/p0", { body: { can: ["hear", "voice"] } })).status, 200);
  await until("told again", async () => (await events(people[0], "can")).at(-1)?.can.join() === "hear,voice");
  await people[0].evaluate((f) => window.speak(f), 2700);
  await hears(people[1], { p0: 2700 });
  await leaveAll(people);
});

test("somebody put out is told why, and their old pass is no use", async () => {
  const people = await gather("out", ["chromium", "webkit"]);
  await hears(people[1], others(2, 1));
  const old = pass("out", "p0");
  assert.equal((await artery.api("DELETE", "/calls/out/people/p0")).status, 204);
  await until("the end", async () => (await events(people[0], "end"))[0]?.code === "removed");
  await until("p0 left", async () => (await events(people[1], "leave")).length === 1);
  const again = await people[0].evaluate((p) => window.enter(p).then(() => "in", (error) => error.code), old);
  assert.equal(again, "removed");
  assert.equal((await artery.api("DELETE", "/calls/out")).status, 204);
  await until("the end for all", async () => (await events(people[1], "end"))[0]?.code === "ended");
  await leaveAll(people);
});

for (const kind of ["chromium", "webkit", "firefox"]) {
  test(`a page in ${kind} that listens once it has joined is told of everything, however fast Artery answered`, async () => {
    const [maya] = await gather(`early ${kind}`, ["chromium"]);
    const late = await openPage(open[kind], pages);
    const told = await late.evaluate(async (given) => {
      const { join } = await import(`${given.url}/artery.js`);
      // Whatever `Call` gives out before anyone can listen is noted here, so this doesn't hang on how fast the machine is.
      const early = [];
      const dispatch = EventTarget.prototype.dispatchEvent;
      let hasJoined = false;
      EventTarget.prototype.dispatchEvent = function (event) { if (!hasJoined && this.constructor.name.endsWith("Call")) early.push(event.type); return dispatch.call(this, event); };
      // Joining is over only well after the sound has been arranged and the connection made.
      const answered = RTCPeerConnection.prototype.setRemoteDescription;
      RTCPeerConnection.prototype.setRemoteDescription = async function (...it) { await answered.apply(this, it); await new Promise((done) => setTimeout(done, 300)); };
      const wrapped = async () => join(given.pass);
      const call = await wrapped();
      hasJoined = true;
      const heard = [];
      for (const type of ["track", "state", "safety-code"]) call.addEventListener(type, ({ detail }) => heard.push(type === "track" ? `track of ${detail.person.id}` : type));
      await new Promise((done) => setTimeout(done, 300));
      await call.leave();
      return { early, heard, order: heard.indexOf("safety-code") < heard.indexOf("track of p0") };
    }, { url: artery.url, pass: pass(`early ${kind}`, "late") });
    assert.deepEqual(told.early, []);
    assert.deepEqual(told.heard.filter((it) => it.startsWith("track")), ["track of p0"]);
    assert.ok(told.heard.includes("state") && told.order, told.heard.join());
    await leaveAll([maya, late]);
  });
}
