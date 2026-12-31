// The other ways to reach Artery than UDP over IPv4, with nothing else offered, so that the browsers have no choice.
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { after, before, test } from "node:test";
import { NEAR, freePort, sleep, startArtery } from "./lib/artery.mjs";
import { enter, hears, launchers, openPage, startPages } from "./lib/browsers.mjs";
import { startNetwork, startWire } from "./lib/network.mjs";

const open = {};
before(async () => { await Promise.all(Object.keys(launchers).map(async (kind) => { open[kind] = await launchers[kind](); })); });
after(async () => { await Promise.all(Object.values(open).map((browser) => browser.close())); });

/** Everybody hears everybody, over media that can only go to this address, and `check` says how it went. */
async function talk(kinds, env, check, during = async () => {}, first = () => {}) {
  const artery = await startArtery({ env });
  first(artery);
  const pages = await startPages(artery);
  try {
    const people = [];
    for (const [i, kind] of kinds.entries()) {
      const page = await openPage(open[kind], pages);
      await enter(page, "ways", `p${i}`, { frequency: 500 + 400 * i });
      people.push(page);
    }
    const everybody = () => Promise.all(people.map((page, me) => hears(page, Object.fromEntries(kinds.map((_, i) => [`p${i}`, 500 + 400 * i]).filter((_, i) => i !== me)))));
    await everybody();
    for (const page of people) check(await page.evaluate(() => window.route()));
    await during(artery, everybody);
    await Promise.all(people.map((page) => page.context().close()));
  } finally {
    pages.close();
    assert.equal(await artery.stop(), 0, artery.log);
  }
}

// Firefox needs an address that isn't loopback, and not every machine has one of IPv6.
const own = Object.values(networkInterfaces()).flat().find((it) => it.family === "IPv6" && !it.internal && !it.address.startsWith("fe80"))?.address;
for (const [name, kinds, address] of [
  ["Chromium and WebKit", ["chromium", "webkit"], "::1"],
  ["Firefox and Chromium", ["firefox", "chromium"], own],
]) {
  test(`${name} hear each other over IPv6 alone`, { skip: !address && "this machine has no IPv6 address but ::1" }, () =>
    talk(kinds, { MEDIA_ADDRESSES: address }, (route) => { assert.equal(route.protocol, "udp"); assert.match(route.address ?? ":", /:/); }));
}

const overTcp = (route) => assert.equal(route.protocol, "tcp", JSON.stringify(route));

for (const kinds of [["chromium", "webkit"], ["firefox", "chromium"], ["webkit", "firefox"]]) {
  test(`${kinds.join(" and ")} hear each other when no UDP gets through`, async () => {
    const network = await startNetwork({ isDown: true });
    try {
      await talk(kinds, { MEDIA_ADDRESSES: network.address, MEDIA_TCP_PORT: String(await freePort()) }, overTcp);
      assert.ok(network.counts.lost > 0, "nobody even tried UDP");
    } finally { network.close(); }
  });
}

test("UDP is what's used when it gets through", () => talk(["chromium", "webkit", "firefox"], {}, (route) => assert.equal(route.protocol, "udp", JSON.stringify(route))));

test("a connection over TCP that's cut is made again, and everybody hears on", async () => {
  // One port outside for both: UDP goes nowhere, and TCP through a wire that can be cut.
  const network = await startNetwork({ isDown: true });
  const port = Number(network.address.split(":").at(-1));
  const media = await freePort();
  const wire = await startWire(media, { host: NEAR, port });
  try {
    await talk(["chromium", "webkit", "firefox"], { MEDIA_ADDRESSES: network.address, MEDIA_PORT: String(media) }, overTcp, async (artery, everybody) => {
      assert.ok(wire.pairs.size >= 3);
      wire.cut();
      await sleep(500);
      await everybody();
    });
  } finally { wire.close(); network.close(); }
});

test("a router that gives everybody another port is followed, with little silence", async () => {
  const network = await startNetwork();
  try {
    await talk(["chromium", "webkit", "firefox"], { MEDIA_ADDRESSES: network.address }, () => {}, async (artery, everybody) => {
      network.renumber();
      await sleep(500);
      const since = Date.now();
      await everybody();
      const silence = Date.now() - since;
      console.log(`    everybody heard everybody again after ${silence} ms`);
      assert.ok(silence < 12_000);
    }, (artery) => { network.target = artery.mediaPort; });
  } finally { network.close(); }
});

/** A check like a browser's, that says "send it here from now on", without the signature that only the two sides can make. */
function forged(username) {
  const name = Buffer.from(username);
  const attribute = (type, value) => {
    const head = Buffer.alloc(4);
    head.writeUInt16BE(type, 0);
    head.writeUInt16BE(value.length, 2);
    return Buffer.concat([head, value, Buffer.alloc((4 - (value.length % 4)) % 4)]);
  };
  const body = Buffer.concat([attribute(0x0006, name), attribute(0x0025, Buffer.alloc(0)), attribute(0x0008, Buffer.alloc(20, 7))]);
  const head = Buffer.alloc(20, 9);
  head.writeUInt16BE(0x0001, 0);
  head.writeUInt16BE(body.length, 2);
  head.writeUInt32BE(0x2112a442, 4);
  return Buffer.concat([head, body]);
}

test("nobody can have somebody's media sent to them by saying that they moved", async () => {
  const network = await startNetwork();
  const names = new Set();
  // The name in a check is sent in the clear, so whoever is on the way knows it.
  network.watch = (packet, up) => { if (up && packet.length > 24 && packet.readUInt16BE(0) === 1 && packet.readUInt16BE(20) === 6) names.add(packet.subarray(24, 24 + packet.readUInt16BE(22)).toString()); };
  const thief = createSocket("udp4");
  let stolen = 0;
  thief.on("message", () => stolen++);
  try {
    await talk(["chromium", "webkit"], { MEDIA_ADDRESSES: network.address }, () => {}, async (artery, everybody) => {
      assert.ok(names.size >= 2);
      network.isDown = true;
      for (let i = 0; i < 20; i++) {
        for (const name of names) thief.send(forged(name), artery.mediaPort, NEAR);
        await sleep(150);
      }
      network.isDown = false;
      await everybody();
      assert.equal(stolen, 0);
    }, (artery) => { network.target = artery.mediaPort; });
  } finally { thief.close(); network.close(); }
});
