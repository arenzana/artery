// Calls between real browsers. Each person's voice is a tone of its own, and what the others hear is measured.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { SECRET, pass, sleep, startArtery, until } from "./lib/artery.mjs";
import { joinBare, sdpOf } from "./lib/bare.mjs";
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

/** Stands in for the browser's devices. Each question waits until the test answers it, as somebody does with the browser's. */
const devices = (page) => page.addInitScript(() => {
  window.asked = [];
  window.given = [];
  const ask = (kinds) => new Promise((done) => window.asked.push((sound = true) => {
    const stream = new MediaStream();
    if (kinds.includes("audio") && (sound || kinds.length === 1)) stream.addTrack(tone(700));
    if (kinds.includes("video")) stream.addTrack(picture("#c00", 320, 180));
    window.given.push(...stream.getTracks());
    done(stream);
  }));
  MediaDevices.prototype.getUserMedia = ({ audio }) => ask([audio ? "audio" : "video"]);
  MediaDevices.prototype.getDisplayMedia = () => ask(["video", "audio"]);
  /** What's still on, after a moment. */
  window.live = async () => {
    await new Promise((done) => setTimeout(done, 300));
    return window.given.filter((track) => track.readyState === "live").map((track) => track.kind);
  };
});

for (const kind of ["chromium", "webkit", "firefox"]) {
  test(`in ${kind}, a device that's allowed too late stays off`, async () => {
    const page = await openPage(open[kind], pages, { prepare: devices });
    await enter(page, `too late ${kind}`, "maya");
    const told = await page.evaluate(async () => {
      const told = {};
      const code = (promise) => promise.then(() => "on", (error) => error.code);
      for (const source of ["voice", "camera", "screen"]) {
        const on = code(call[source].on());
        await call[source].off();
        window.asked.pop()();
        told[source] = [await on, await window.live(), call[source].track ?? null];
      }
      // The second question is the one that counts, whichever is answered first.
      const first = code(call.voice.on());
      const second = code(call.voice.on());
      window.asked.pop()();
      told.second = [await second, await window.live()];
      window.asked.pop()();
      told.first = [await first, await window.live()];
      // Muted while the browser was still asking.
      const muted = code(call.voice.on());
      call.voice.mute();
      window.asked.pop()();
      told.muted = [await muted, call.voice.muted, call.voice.track.enabled];
      const left = ["voice", "camera", "screen"].map((source) => code(call[source].on()));
      await call.leave();
      for (const answer of window.asked.splice(0)) answer();
      told.left = [await Promise.all(left), await window.live()];
      told.after = [await code(call.voice.on()), window.asked.length];
      return told;
    });
    assert.deepEqual(told, {
      voice: ["cancelled", [], null],
      camera: ["cancelled", [], null],
      screen: ["cancelled", [], null],
      second: ["on", ["audio"]],
      first: ["cancelled", ["audio"]],
      muted: ["on", true, false],
      left: [["ended", "ended", "ended"], []],
      after: ["ended", 0],
    });
    await leaveAll([page]);
  });

  test(`in ${kind}, the sound of a screen ends with its share`, async () => {
    const page = await openPage(open[kind], pages, { prepare: devices });
    const friend = await openPage(open.chromium, pages);
    const name = `screens ${kind}`;
    await enter(page, name, "maya");
    await enter(friend, name, "friend");
    const share = (sound) => page.evaluate(async (sound) => {
      const on = call.screen.on();
      window.asked.pop()(sound);
      await on;
    }, sound);
    const seen = () => friend.evaluate(() => call.people.flatMap((person) => person.tracks.map((track) => `${track.kind}${track.muted ? " muted" : ""}`)).sort().join());
    await share(true);
    await until("both", async () => (await seen()) === "screen,screen-sound");
    await page.evaluate(() => call.screen.mute());
    await until("both muted", async () => (await seen()) === "screen muted,screen-sound muted");
    // Another share, without sound: the first one's must not be heard any more.
    await share(false);
    await until("only the picture", async () => (await seen()) === "screen", 4000);
    assert.deepEqual(await page.evaluate(() => window.live()), ["video"]);
    await share(true);
    await until("both again", async () => (await seen()) === "screen,screen-sound");
    await page.evaluate(() => call.screen.off());
    assert.deepEqual(await page.evaluate(() => window.live()), []);
    await share(true);
    assert.equal((await artery.api("PATCH", `/calls/${encodeURIComponent(name)}/people/maya`, { body: { can: ["hear"] } })).status, 200);
    await until("told", async () => (await events(page, "can")).at(-1)?.can.join() === "hear");
    assert.deepEqual(await page.evaluate(() => window.live()), []);
    assert.equal((await artery.api("PATCH", `/calls/${encodeURIComponent(name)}/people/maya`, { body: { can: ["screen"] } })).status, 200);
    await until("told again", async () => (await events(page, "can")).at(-1)?.can.join() === "screen");
    await share(true);
    await page.evaluate(() => call.leave());
    assert.deepEqual(await page.evaluate(() => window.live()), []);
    await leaveAll([page, friend]);
  });
}

test("a right that's taken while the browser asks keeps the microphone off", async () => {
  const page = await openPage(open.chromium, pages, { prepare: devices });
  await enter(page, "asking", "maya");
  await page.evaluate(() => { window.pending = call.voice.on().then(() => "on", (error) => error.code); });
  for (const can of [["hear"], ["hear", "voice"]]) {
    assert.equal((await artery.api("PATCH", "/calls/asking/people/maya", { body: { can } })).status, 200);
    await until("told", async () => (await events(page, "can")).at(-1)?.can.join() === can.join());
  }
  await page.evaluate(() => window.asked.pop()());
  assert.equal(await page.evaluate(() => window.pending), "cancelled");
  assert.deepEqual(await page.evaluate(() => window.live()), []);
  await leaveAll([page]);
});

test("joining that fails halfway leaves nothing behind", async () => {
  for (const kind of ["chromium", "webkit", "firefox"]) {
    const page = await openPage(open[kind], pages, { prepare: (it) => it.addInitScript(() => {
      RTCPeerConnection.prototype.setLocalDescription = async () => { throw new Error("no luck"); };
      const Work = window.Worker;
      window.workers = [];
      window.Worker = class extends Work { constructor(...given) { super(...given); window.workers.push(this); } terminate() { this.isEnded = true; super.terminate(); } };
    }) });
    const name = `halfway ${kind}`;
    const failure = await page.evaluate((pass) => window.enter(pass).then(() => "joined", (error) => error.message), pass(name, "maya"));
    assert.equal(failure, "no luck");
    await until("nobody is there", async () => (await artery.api("GET", `/calls/${encodeURIComponent(name)}`)).status === 404, 2000);
    assert.deepEqual(await page.evaluate(() => [window.peers.map((peer) => peer.connectionState), window.workers.map((it) => it.isEnded)]), [["closed"], [true]]);
    await page.context().close();
  }
});

test("a microphone that can't be sent is let go of", async () => {
  const page = await openPage(open.chromium, pages, { prepare: devices });
  await enter(page, "unsendable", "maya");
  const told = await page.evaluate(async () => {
    const real = RTCPeerConnection.prototype.setLocalDescription;
    RTCPeerConnection.prototype.setLocalDescription = async () => { throw new Error("no luck"); };
    const on = call.voice.on();
    window.asked.pop()();
    const failure = await on.catch((error) => error.message);
    RTCPeerConnection.prototype.setLocalDescription = real;
    return [failure, await window.live(), call.voice.track ?? null, call.state];
  });
  assert.deepEqual(told, ["no luck", [], null, "connected"]);
  await leaveAll([page]);
});

test("a new pass that comes after leaving brings nobody back", async () => {
  // An Artery that has forgotten everyone, and takes no old pass.
  let connections = 0;
  const page = await openPage(open.chromium, pages, { prepare: (it) => it.routeWebSocket(/\/v1\//, (near) => {
    const which = ++connections;
    near.onMessage((data) => {
      const { type } = JSON.parse(data);
      if (type === "join" && which !== 2 && which !== 3) near.send(JSON.stringify({ type: "joined", device: `d${which}`, resume: "r", can: [], people: [] }));
      else if (type === "resume") near.send('{"type":"error","code":"gone","error":""}');
      else if (type === "join") near.send('{"type":"error","code":"pass-expired","error":""}');
      if (which === 1 && type === "join") setTimeout(() => near.close({ code: 3001 }), 300);
    });
  }) });
  await page.evaluate((pass) => {
    window.renewed = new Promise((done) => { window.renew = () => new Promise((give) => { done(); window.give = () => give(pass); }); });
    return window.enter(pass, { encryption: "transport", renews: true });
  }, pass("after leaving", "maya"));
  await page.evaluate(() => window.renewed);
  assert.equal(connections, 3);
  await page.evaluate(() => { call.leave(); window.give(); });
  await sleep(1000);
  assert.deepEqual([connections, await state(page)], [3, "ended"]);
  await leaveAll([page]);
});

for (const kind of ["chromium", "webkit", "firefox"]) {
  test(`in the largest call, with everything on, ${kind} has every voice and as much of the rest as fits`, async (t) => {
    const large = await startArtery({ apps: [{ key: "demo", secret: SECRET, maxPeople: 100 }] });
    t.after(() => large.stop());
    const sends = ["screen-sound", "camera", "screen", "voice"];
    const crowd = new Map();
    for (let i = 0; i < 99; i++) {
      const it = await joinBare(large, pass("large", `p${i}`));
      it.say({ type: "offer", id: 1, sdp: sdpOf(["audio", "video", "video", "audio"].map((media) => [media, "sendonly"])), sends: sends.map((track, mid) => ({ mid: String(mid), track, muted: true })), wants: [] });
      const answer = await it.next(["answer", "error"]);
      assert.equal(answer.type, "answer", JSON.stringify(answer));
      crowd.set(`p${i}`, it);
    }
    t.after(() => { for (const it of crowd.values()) it.close(); });
    const page = await openPage(open[kind], pages, { server: large.url });
    await enter(page, "large", "maya", { options: { encryption: "transport" } });
    const seen = () => page.evaluate(() => {
      const tracks = call.people.flatMap((person) => person.tracks.map((track) => ({ kind: track.kind, person: person.id })));
      const count = (kind) => tracks.filter((track) => track.kind === kind).length;
      return { people: call.people.length, voices: count("voice"), cameras: count("camera"), screens: count("screen"), sounds: count("screen-sound"), first: tracks.find((track) => track.kind === "camera")?.person };
    });
    // A track that Artery's answer has no section for would never be seen, whatever `people` says.
    const isAnswered = () => page.evaluate(() => { const parts = window.peers.at(-1).remoteDescription.sdp.split(/^m=/m).slice(1); return [window.peers.length, parts.length, parts.filter((part) => /^\w+ 0 /.test(part)).length]; });
    let last;
    const has = (expected) =>
      until("", async () => { last = await seen(); return Object.entries(expected).every(([name, n]) => last[name] === n); }, 20_000)
        .catch(async () => assert.fail(`${JSON.stringify(last)} ${JSON.stringify(await events(page, "end"))} ${page.errors}`));
    await has({ people: 99, voices: 99, cameras: 17, screens: 4, sounds: 4 });
    // Somebody who was seen goes, and there's room for the next.
    crowd.get(last.first).close();
    await has({ people: 98, voices: 98, cameras: 17, screens: 4, sounds: 4 });
    assert.deepEqual([await isAnswered(), await events(page, "end")], [[1, 124, 0], []]);
    await page.context().close();
  });
}
