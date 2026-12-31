// Cameras and screens between real browsers. Each person's picture has a colour of its own, which is read from what the
// others see.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { freePort, sleep, startArtery, until } from "./lib/artery.mjs";
import { enter, events, hears, startBrowsers, look, openPage, sees, startPages } from "./lib/browsers.mjs";
import { startNetwork } from "./lib/network.mjs";

const RED = [200, 0, 0], GREEN = [0, 160, 0], BLUE = [0, 0, 200];
const css = (colour) => `rgb(${colour.join()})`;
const open = {};
let artery, pages, network;
before(async () => {
  const ports = [await freePort(), await freePort(), await freePort()];
  network = await startNetwork({ target: ports[2] });
  artery = await startArtery({ ports, env: { MEDIA_ADDRESSES: network.address } });
  pages = await startPages(artery);
  Object.assign(open, await startBrowsers());
});
after(async () => {
  await Promise.all(Object.values(open).map((browser) => browser.close()));
  pages.close();
  network.close();
  assert.equal(await artery.stop(), 0, artery.log);
});
const leaveAll = (people) => Promise.all(people.map((page) => page.context().close()));
const film = (page, colour) => page.evaluate((c) => window.film(c), css(colour));
async function pair(call, kinds) {
  const people = [];
  for (const [i, kind] of kinds.entries()) {
    const page = await openPage(open[kind], pages);
    await enter(page, call, `p${i}`, { frequency: 500 + 500 * i });
    people.push(page);
  }
  return people;
}

for (const kinds of [["chromium", "chromium"], ["chromium", "webkit"], ["webkit", "chromium"], ["webkit", "webkit"], ["firefox", "chromium"], ["chromium", "firefox"], ["firefox", "webkit"]]) {
  test(`a camera from ${kinds[0]} to ${kinds[1]}, in the size that its element has`, async () => {
    const people = await pair(kinds.join(), kinds);
    await film(people[0], RED);
    await sees(people[1], { p0: RED }, { width: (w) => w > 0 && w <= 320 });
    await people[1].evaluate(() => window.hang(900));
    await sees(people[1], { p0: RED }, { width: (w) => w >= 640, within: 30_000 });
    await people[1].evaluate(() => window.hang(200));
    await sees(people[1], { p0: RED }, { width: (w) => w <= 320 });
    // The sound is there all along.
    await hears(people[1], { p0: 500 });
    await leaveAll(people);
  });
}

test("a hidden picture costs nothing, and comes back when it's shown", async () => {
  const people = await pair("hidden", ["chromium", "webkit"]);
  await film(people[0], GREEN);
  await sees(people[1], { p0: GREEN });
  await people[1].evaluate(() => window.hang(300));
  await sees(people[1], { p0: GREEN });
  await people[1].evaluate(() => { for (const v of document.querySelectorAll("video")) v.style.display = "none"; });
  const packets = async () => (await people[1].evaluate(() => window.received())).find((r) => r.kind === "video").packets;
  await sleep(1000);
  const before = await packets();
  await sleep(1500);
  assert.ok((await packets()) - before <= 2);
  await people[1].evaluate(() => { for (const v of document.querySelectorAll("video")) v.style.display = ""; });
  await sees(people[1], { p0: GREEN });
  await leaveAll(people);
});

test("`quality` decides over the element, until it's given back", async () => {
  const people = await pair("quality", ["chromium", "chromium"]);
  await film(people[0], BLUE);
  await sees(people[1], { p0: BLUE }, { width: (w) => w <= 320 });
  await people[1].evaluate(() => window.call.quality(window.call.people[0], "large"));
  await sees(people[1], { p0: BLUE }, { width: (w) => w >= 640, within: 30_000 });
  await people[1].evaluate(() => window.call.quality(window.call.people[0], undefined));
  await sees(people[1], { p0: BLUE }, { width: (w) => w <= 320 });
  await leaveAll(people);
});

test("a screen and a camera at once, and one who comes late sees both within seconds", async () => {
  const people = await pair("screen", ["chromium", "webkit"]);
  await film(people[0], RED);
  await people[0].evaluate((c) => window.share(c), css(BLUE));
  await sees(people[1], { p0: RED });
  await sees(people[1], { p0: BLUE }, { kind: "screen" });
  const late = await openPage(open.chromium, pages);
  const began = Date.now();
  await enter(late, "screen", "late");
  await sees(late, { p0: RED });
  await sees(late, { p0: BLUE }, { kind: "screen" });
  console.log(`    the late one saw both after ${Date.now() - began} ms`);
  await people[0].evaluate(() => window.call.screen.off());
  await until("the screen ended", async () => (await events(late, "untrack")).some((e) => e.kind === "screen"));
  await sees(late, { p0: RED });
  assert.equal((await look(late)).length, 1);
  await leaveAll([...people, late]);
});

for (const kind of ["chromium", "webkit", "firefox"]) {
  test(`a camera and a screen in ${kind} that were off come back`, async () => {
    const people = await pair(`back ${kind}`, [kind, "chromium"]);
    for (const [first, second] of [[RED, GREEN], [BLUE, RED]]) {
      await film(people[0], first);
      await people[0].evaluate((c) => window.share(c), css(second));
      await sees(people[1], { p0: first });
      await sees(people[1], { p0: second }, { kind: "screen" });
      await people[0].evaluate(() => Promise.all([call.camera.off(), call.screen.off()]));
      await until("both ended", async () => (await look(people[1])).length === 0);
    }
    await leaveAll(people);
  });
}

// Everything that comes later needs another offer, which a camera or a screen that has gone mustn't stand in the way of.
for (const kind of ["chromium", "webkit", "firefox"]) for (const what of ["camera", "screen"]) for (const why of ["was off", "wasn't allowed"]) {
  test(`somebody who joins ${kind} after its ${what} ${why} is heard and seen, and the ${what} can come back`, async () => {
    const call = `later ${kind} ${what} ${why.length}`;
    const may = async (can) => assert.equal((await artery.api("PATCH", `/calls/${encodeURIComponent(call)}/people/p0`, { body: { can } })).status, 200);
    const people = await pair(call, [kind, "chromium"]);
    const show = (colour) => (what === "camera" ? film(people[0], colour) : people[0].evaluate((c) => window.share(c), css(colour)));
    await show(RED);
    await sees(people[1], { p0: RED }, { kind: what });
    if (why === "was off") await people[0].evaluate((it) => call[it].off(), what);
    else await may(["hear", "voice"]);
    await until("it ended", async () => (await look(people[1])).length === 0);

    const late = await openPage(open.chromium, pages);
    people.push(late);
    await enter(late, call, "late", { frequency: 1500 });
    await film(late, BLUE);
    await hears(people[0], { p1: 1000, late: 1500 });
    await sees(people[0], { late: BLUE });
    await hears(late, { p0: 500, p1: 1000 });

    if (why !== "was off") {
      await may(["hear", "voice", "camera", "screen"]);
      await until("the right is back", () => people[0].evaluate((it) => call.can.includes(it), what));
    }
    await show(GREEN);
    await sees(people[1], { p0: GREEN, ...(what === "camera" && { late: BLUE }) }, { kind: what });
    await sees(late, { p0: GREEN }, { kind: what });
    assert.deepEqual(await events(people[0], "end"), []);
    await leaveAll(people);
  });
}

test("five people with cameras see each other", async () => {
  const colours = [RED, GREEN, BLUE, [200, 200, 0], [0, 180, 180]];
  const people = await pair("five", ["chromium", "webkit", "firefox", "webkit", "chromium"]);
  for (const [i, page] of people.entries()) await film(page, colours[i]);
  await Promise.all(people.map((page, me) => sees(page, Object.fromEntries(colours.map((c, i) => [`p${i}`, c]).filter((_, i) => i !== me)), { within: 40_000 })));
  await leaveAll(people);
});

test("pictures go on over a network that loses 5%, with 20 ms of jitter", async () => {
  const people = await pair("lossy", ["chromium", "webkit"]);
  await film(people[0], RED);
  await sees(people[1], { p0: RED });
  Object.assign(network, { loss: 0.05, jitter: 20 });
  try {
    let moving = 0;
    for (let i = 0; i < 20; i++) if ((await look(people[1]))[0].moves) moving++;
    console.log(`    the picture moved in ${moving} of 20 half seconds`);
    assert.ok(moving >= 16);
  } finally {
    Object.assign(network, { loss: 0, jitter: 0 });
  }
  await leaveAll(people);
});
