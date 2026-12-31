// Two real browsers through networks that lose, delay, reorder, repeat, or stop, and an Artery that goes away. Which two
// is in PAIR.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { freePort, sleep, startArtery, until } from "./lib/artery.mjs";
import { enter, events, hears, hearsNothingOf, isTone, launchers, listen, openPage, startPages, state } from "./lib/browsers.mjs";
import { startNetwork, startWire } from "./lib/network.mjs";

const KINDS = (process.env.PAIR ?? "chromium-webkit").split("-");
const tone = (i) => 400 + i * 230;
const open = {};
const leaveAll = (people) => Promise.all(people.map((page) => page.context().close()));
const others = (n, me) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, tone(i)]).filter((_, i) => i !== me));

let network, wire, shaky, shakyPages;
before(async () => {
  const ports = [await freePort(), await freePort(), await freePort()];
  network = await startNetwork({ target: ports[2] });
  shaky = await startArtery({ ports, env: { MEDIA_ADDRESSES: network.address } });
  wire = await startWire(shaky.port);
  shakyPages = await startPages(shaky);
  await Promise.all([...new Set(KINDS)].map(async (kind) => { open[kind] = await launchers[kind](); }));
});
after(async () => {
  await Promise.all(Object.values(open).map((browser) => browser.close()));
  wire.close(); network.close(); shakyPages.close();
  await shaky.stop();
});
const pair = async (call, options) => {
  const people = [];
  for (const [i, kind] of KINDS.entries()) {
    const page = await openPage(open[kind], shakyPages, { server: wire.url });
    await enter(page, call, `p${i}`, { frequency: tone(i), options });
    people.push(page);
  }
  await Promise.all(people.map((page, i) => hears(page, others(2, i))));
  return people;
};

test("a WebSocket that's cut comes back, and nobody sees anyone leave", async () => {
  const people = await pair("cut");
  wire.cut();
  await until("both noticed", async () => (await events(people[0], "state")).some((e) => e.state === "reconnecting") && (await events(people[1], "state")).some((e) => e.state === "reconnecting"));
  await until("both are back", async () => (await state(people[0])) === "connected" && (await state(people[1])) === "connected");
  await Promise.all(people.map((page, i) => hears(page, others(2, i))));
  for (const page of people) assert.equal((await events(page, "leave")).length, 0);
  await leaveAll(people);
});

test("everything goes dead for eight seconds and comes back, without anyone leaving", async () => {
  const people = await pair("dead");
  network.isDown = true;
  wire.die();
  await sleep(8000);
  network.isDown = false;
  wire.live();
  const began = Date.now();
  await Promise.all(people.map((page, i) => hears(page, others(2, i), 25_000)));
  console.log(`    heard again ${Date.now() - began} ms after the network was back`);
  for (const page of people) assert.equal((await events(page, "leave")).length, 0);
  await leaveAll(people);
});

test("everything goes dead for longer than the grace, and they join again", async () => {
  const people = await pair("long");
  network.isDown = true;
  wire.die();
  await sleep(40_000);
  network.isDown = false;
  wire.live();
  await Promise.all(people.map((page, i) => hears(page, others(2, i), 30_000)));
  await leaveAll(people);
});

test("mute that's pressed while nobody is connected holds afterwards", async () => {
  const people = await pair("offline mute");
  await people[0].evaluate(() => window.call.voice.mute());
  await hearsNothingOf(people[1], "p0");
  wire.die();
  await people[0].evaluate(() => window.call.voice.mute(false));
  await sleep(1000);
  wire.cut();
  wire.live();
  await hears(people[1], { p0: tone(0) }, 20_000);
  await leaveAll(people);
});

test("Artery is killed in the middle of a call and started again, and the call goes on", async () => {
  const people = await pair("killed");
  await shaky.stop("SIGKILL");
  await sleep(1500);
  shaky = await startArtery({ ports: shaky.ports, env: { MEDIA_ADDRESSES: network.address } });
  const began = Date.now();
  await Promise.all(people.map((page, i) => hears(page, others(2, i), 30_000)));
  console.log(`    heard again ${Date.now() - began} ms after it was back`);
  await leaveAll(people);
});

test("Artery is stopped in an orderly way, and the call goes on when it's back", async () => {
  const people = await pair("stopped");
  assert.equal(await shaky.stop("SIGTERM"), 0);
  await sleep(500);
  shaky = await startArtery({ ports: shaky.ports, env: { MEDIA_ADDRESSES: network.address } });
  await Promise.all(people.map((page, i) => hears(page, others(2, i), 30_000)));
  await leaveAll(people);
});

for (const [name, how] of [
  ["5% lost", { loss: 0.05 }],
  ["10% lost, with 30 ms of jitter, out of order", { loss: 0.1, jitter: 30 }],
  ["a tenth repeated", { duplicate: 0.1 }],
  ["150 ms away", { delay: 150, jitter: 10 }],
  ["20% lost, 80 ms away, 40 ms of jitter, 5% repeated", { loss: 0.2, delay: 80, jitter: 40, duplicate: 0.05 }],
]) {
  test(`a bad network: ${name}`, async () => {
    Object.assign(network, how);
    try {
      const people = await pair(name);
      let good = 0;
      const looks = 12;
      for (let i = 0; i < looks; i++) for (const [n, page] of people.entries()) if (isTone((await listen(page))[0], tone(1 - n))) good++;
      console.log(`    the right tone in ${good} of ${looks * 2} looks`);
      assert.ok(good >= looks * 2 * 0.8, `${good} of ${looks * 2}`);
      for (const page of people) assert.equal((await events(page, "end")).length, 0);
      await leaveAll(people);
    } finally {
      Object.assign(network, { loss: 0, jitter: 0, delay: 0, duplicate: 0 });
    }
  });
}
