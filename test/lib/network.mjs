// A bad network between browsers and Artery: it loses, delays, reorders and repeats packets, and can stop altogether.
// Its chances come from a seed, so that a run can be had again.
import { createSocket } from "node:dgram";
import { connect, createServer } from "node:net";
import { NEAR } from "./artery.mjs";

/** Mulberry32: small, and good enough for choosing which packets to lose. */
export function chances(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function startNetwork({ seed = 1, ...first } = {}) {
  const next = chances(seed);
  const network = {
    /** Shares from 0 to 1, and milliseconds. `jitter` is added at random, which also reorders. */
    loss: 0, delay: 0, jitter: 0, duplicate: 0, isDown: false, target: 0,
    counts: { passed: 0, lost: 0, repeated: 0 },
    ...first,
  };
  const front = createSocket("udp4");
  const backs = new Map();
  const pass = (send, packet, up) => {
    network.watch?.(packet, up);
    if (network.isDown || next() < network.loss) return void network.counts.lost++;
    network.counts.passed++;
    const copies = next() < network.duplicate ? 2 : 1;
    if (copies === 2) network.counts.repeated++;
    for (let i = 0; i < copies; i++) {
      const wait = network.delay + next() * network.jitter;
      if (wait > 0) setTimeout(send, wait);
      else send();
    }
  };
  let isClosed = false;
  front.on("message", (packet, from) => {
    const key = `${from.address}:${from.port}`;
    let back = backs.get(key);
    if (!back) {
      back = createSocket("udp4");
      back.on("message", (answer) => pass(() => !isClosed && front.send(answer, from.port, from.address), answer, false));
      back.on("error", () => {});
      backs.set(key, back);
    }
    pass(() => !isClosed && back.send(packet, network.target, "127.0.0.1"), packet, true);
  });
  await new Promise((done) => front.bind(0, NEAR, done));
  network.address = `${NEAR}:${front.address().port}`;
  /** Everybody comes from a new port from now on, and the old ones lead nowhere, as when a router forgets who's who. */
  network.renumber = () => { for (const back of backs.values()) back.close(); backs.clear(); };
  network.close = () => {
    isClosed = true;
    front.close();
    for (const back of backs.values()) back.close();
  };
  return network;
}

/** A wire for the WebSocket, which can go dead without a word, as a phone that loses its network does. */
export async function startWire(target, { host = "127.0.0.1", port = 0 } = {}) {
  const wire = { isDead: false, pairs: new Set() };
  const server = createServer((near) => {
    const far = connect(target, "127.0.0.1");
    const pair = { near, far };
    wire.pairs.add(pair);
    near.on("data", (data) => { if (!wire.isDead && !pair.isDead) far.write(data); });
    far.on("data", (data) => { if (!wire.isDead && !pair.isDead) near.write(data); });
    for (const [one, other] of [[near, far], [far, near]]) {
      one.on("error", () => {});
      one.on("close", () => { wire.pairs.delete(pair); if (!pair.isDead) other.destroy(); });
    }
  });
  await new Promise((done) => server.listen(port, host, done));
  wire.port = server.address().port;
  wire.url = `http://${host}:${wire.port}`;
  /** Nothing gets through any more on what's open, and nobody is told. New connections work once it's back. */
  wire.die = () => { wire.isDead = true; for (const pair of wire.pairs) pair.isDead = true; };
  wire.live = () => { wire.isDead = false; };
  wire.cut = () => { for (const { near, far } of wire.pairs) { near.destroy(); far.destroy(); } };
  wire.close = () => { wire.cut(); server.close(); };
  return wire;
}
