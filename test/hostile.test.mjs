// What people who mean harm, or are only broken, send to our own server on this machine. A call goes on all the while,
// and at the end its people have to be there still, undisturbed.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { connect } from "node:net";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { joinBare, sdpOf } from "./lib/bare.mjs";
import { chances } from "./lib/network.mjs";
import { OTHER, SECRET, pass, sign, sleep, startArtery, until } from "./lib/artery.mjs";

let artery, maya, leo, descriptors;
const next = chances(42);
const openFiles = () => Number(execFileSync("sh", ["-c", `lsof -p ${artery.pid} 2>/dev/null | wc -l`]).toString());
const memory = () => Number(execFileSync("ps", ["-o", "rss=", "-p", artery.pid]).toString()) / 1024;
const isWell = async () => {
  assert.ok(artery.isRunning, artery.log);
  for (const it of [maya, leo]) {
    it.say({ type: "ping" });
    await it.next("pong", 2000);
  }
};
before(async () => {
  artery = await startArtery();
  maya = await joinBare(artery, pass("quiet", "maya"));
  leo = await joinBare(artery, pass("quiet", "leo"));
  descriptors = openFiles();
});
after(async () => {
  try {
    await isWell();
    assert.ok(!maya.messages.some((m) => m.type === "leave" && m.device === leo.joined.device));
    await until("every descriptor is given back", () => openFiles() <= descriptors + 1, 30_000);
  } finally {
    assert.equal(await artery.stop(), 0, artery.log);
  }
});

const now = () => Math.floor(Date.now() / 1000);
const good = (more = {}) => ({ iss: "demo", call: "quiet", sub: "eve", iat: now(), exp: now() + 300, ...more });
const b64 = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const codeOf = (text) => joinBare(artery, text).then((it) => { it.close(); return "in"; }, (error) => error.code);

test("passes that are forged, old, or somebody else's", async () => {
  const [head, body, signature] = sign(good()).split(".");
  const cases = {
    "pass-malformed": ["", "x", "a.b", "a.b.c.d", `${head}.${body}`, `${head}.${body}.`, `${head}.${body}.${signature}=`, `${head}.${body}.${signature}.`, ` ${head}.${body}.${signature}`, `${b64({ alg: "none" })}.${body}.`, `${b64({ alg: "none" })}.${body}.${signature}`],
    "pass-unsigned": [
      `${head}.${body}.${signature.slice(0, -4)}AAAA`, sign(good(), "wrong-secret-wrong-secret-wrong-secret"), sign(good(), OTHER), sign(good({ iss: "other" })), sign(good({ iss: "nobody" })),
      `${head}.${b64(good({ sub: "admin" }))}.${signature}`,
    ],
    "pass-expired": [sign(good({ iat: now() - 400, exp: now() - 1 })), sign(good({ iat: now() - 60, exp: now() }))],
    "pass-too-soon": [sign(good({ iat: now() + 120, exp: now() + 300 }))],
    "pass-too-long": [sign(good({ exp: now() + 3600 })), sign(good({ iat: now() - 500, exp: now() + 200 }))],
    "pass-over": [sign(good({ until: now() - 1 }))],
    "pass-invalid": [sign(good({ sub: undefined })), sign(good({ call: "" })), sign(good({ sub: "x".repeat(129) })), sign(good({ can: ["fly"] })), sign(good({ can: "hear" })), sign(good({ name: "a\nb" })), sign(good({ data: "x".repeat(1100) })), sign(good({ exp: "soon" })), sign(good({ iat: undefined })), sign(good({ sub: 7 }))],
  };
  for (const [code, passes] of Object.entries(cases)) for (const text of passes) assert.equal(await codeOf(text), code, `${text.slice(0, 200)} ${Buffer.from(text.split(".")[1] ?? "", "base64url").toString().slice(0, 200)}`);
  for (const header of [{ alg: "none" }, { alg: "HS512" }, { alg: "RS256" }, { alg: "hs256" }, {}, { alg: "HS256", crit: ["b64"], b64: false }, { alg: "HS256", crit: [] }]) assert.notEqual(await codeOf(sign(good(), SECRET, header)), "in", JSON.stringify(header));
  assert.equal(await codeOf(sign(good())), "in");
  await isWell();
});

test("a pass that's used over and over brings one person's few devices, and no more", async () => {
  const text = pass("replayed", "eve");
  const joined = [];
  let refused = 0;
  for (let i = 0; i < 20; i++) await joinBare(artery, text).then((it) => joined.push(it), (error) => { assert.equal(error.code, "too-many-devices"); refused++; });
  assert.equal(joined.length, 4);
  assert.equal(refused, 16);
  for (const it of joined) it.close();
});

/** A WebSocket made by hand, to break the rules with. */
function raw() {
  const socket = connect(artery.port, "127.0.0.1");
  const it = { socket, got: Buffer.alloc(0), isClosed: false };
  socket.on("data", (data) => (it.got = Buffer.concat([it.got, data])));
  socket.on("error", () => {});
  it.closed = new Promise((done) => socket.on("close", () => { it.isClosed = true; done(); }));
  socket.write(`GET /v1/join HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n\r\n`);
  it.isOpen = until("the upgrade", () => it.got.includes("\r\n\r\n"));
  /** The code of the close that came, if one did. */
  it.code = () => {
    let at = it.got.indexOf("\r\n\r\n") + 4;
    while (at + 1 < it.got.length) {
      const length = it.got[at + 1] < 126 ? it.got[at + 1] : it.got.readUInt16BE(at + 2);
      const from = at + (it.got[at + 1] < 126 ? 2 : 4);
      if ((it.got[at] & 15) === 8) return it.got.readUInt16BE(from);
      at = from + length;
    }
    return undefined;
  };
  return it;
}
function frame(opcode, payload, { fin = true, masked = true, length = payload.length } = {}) {
  const head = [Buffer.from([(fin ? 128 : 0) | opcode])];
  const mask = masked ? 128 : 0;
  if (length < 126) head.push(Buffer.from([mask | length]));
  else if (length < 65536) head.push(Buffer.from([mask | 126, length >> 8, length & 255]));
  else { const long = Buffer.alloc(9); long[0] = mask | 127; long.writeBigUInt64BE(BigInt(length), 1); head.push(long); }
  return Buffer.concat([...head, masked ? Buffer.alloc(4) : Buffer.alloc(0), payload]);
}

/** One that has shown a pass, and may say more than a stranger. */
async function rawMember() {
  const it = raw();
  await it.isOpen;
  it.socket.write(frame(1, Buffer.from(JSON.stringify({ type: "join", pass: pass("quiet", "eve") }))));
  await until("in", () => it.got.includes('"joined"'));
  return it;
}

test("frames that break the rules close only their own WebSocket, with the right code", async () => {
  const text = Buffer.from('{"type":"ping"}');
  for (const [name, bytes, code, isMember] of [
    ["no mask", frame(1, text, { masked: false }), 1002],
    ["binary", frame(2, text), 1003],
    // The library calls this a broken frame. RFC 6455 only asks that the connection fails.
    ["not UTF-8", frame(1, Buffer.from([0xff, 0xfe])), 1002],
    ["not UTF-8, in pieces", Buffer.concat([frame(1, Buffer.from([0xf0, 0x9f]), { fin: false }), frame(0, Buffer.from([0x41]))]), 1007, true],
    ["too long", frame(1, Buffer.alloc(300_000, 97)), 1009, true],
    ["too long for a stranger", frame(1, Buffer.alloc(16_385, 97)), 1009],
    ["a stranger's text in pieces", frame(1, text, { fin: false }), 1009],
    ["a length of 2^62", frame(1, text, { length: 2 ** 62 }), 1009],
    ["a continuation of nothing", frame(0, text), 1002],
    ["a long ping", frame(9, Buffer.alloc(200)), 1002],
    ["a ping in pieces", frame(9, text, { fin: false }), 1002],
    ["reserved bits", Buffer.concat([Buffer.from([0xf1]), frame(1, text).subarray(1)]), 1002],
    ["an unknown opcode", frame(5, text), 1002],
    ["a text inside another", Buffer.concat([frame(1, text, { fin: false }), frame(1, text)]), 1002, true],
  ]) {
    const it = isMember ? await rawMember() : raw();
    await it.isOpen;
    it.socket.write(bytes);
    await until(name, () => it.code() !== undefined || it.isClosed, 6000);
    assert.equal(it.code(), code, name);
    it.socket.destroy();
  }
  await isWell();
});

test("a message in endless pieces stops at the limit", async () => {
  const it = await rawMember();
  it.socket.write(frame(1, Buffer.alloc(60_000, 97), { fin: false }));
  for (let i = 0; i < 10 && !it.isClosed; i++) it.socket.write(frame(0, Buffer.alloc(60_000, 97), { fin: false }));
  await until("the close", () => it.code() === 1009 || it.isClosed, 6000);
  it.socket.destroy();
});

test("a crowd of strangers holds next to no memory, however much each sends", async () => {
  const before = memory();
  const crowd = Array.from({ length: 90 }, raw);
  await Promise.all(crowd.map((it) => it.isOpen));
  // As much of a first message as is taken, and then the start of one that isn't.
  for (const it of crowd.slice(0, 45)) it.socket.write(frame(1, Buffer.alloc(16_000, 97), { length: 16_384 }));
  for (const it of crowd.slice(45)) it.socket.write(Buffer.concat([frame(1, Buffer.alloc(200_000, 97), { fin: false }), frame(0, Buffer.alloc(200_000, 97), { fin: false, length: 262_000 })]));
  await until("the greedy ones are told", () => crowd.slice(45).every((it) => it.isClosed || it.code() === 1009));
  console.log(`    memory went from ${before.toFixed(0)} to ${memory().toFixed(0)} MB`);
  assert.ok(memory() < before + 10);
  for (const it of crowd) it.socket.destroy();
  await isWell();
});

test("the longest keys that are taken get in with their pass", async () => {
  const text = pass("long", "eve", { data: "x".repeat(1000), name: "\u00e9".repeat(128) });
  (await joinBare(artery, text, { type: "join", pass: text, keys: "a".repeat(6144) })).close();
});

test("one that never reads is dropped before it costs much memory", async () => {
  const before = memory();
  const slow = raw();
  await slow.isOpen;
  slow.socket.write(frame(1, Buffer.from(JSON.stringify({ type: "join", pass: pass("slow", "sloth") }))));
  await until("in", () => slow.got.includes("joined"));
  slow.socket.pause();
  // Others come and go, each with a kilobyte that everyone in the call is told.
  for (let i = 0; i < 6000; i += 20) {
    const some = await Promise.all(Array.from({ length: 20 }, (_, n) => joinBare(artery, pass("slow", `p${i + n}`, { data: "x".repeat(1000) }))));
    for (const it of some) it.close();
  }
  console.log(`    memory went from ${before.toFixed(0)} to ${memory().toFixed(0)} MB`);
  assert.ok(memory() < before + 100);
  // It was let go of long ago, and then had the grace of anyone whose connection is lost.
  await until("the slow one is gone", async () => (await artery.api("GET", "/calls/slow")).status === 404, 17_000);
  slow.socket.destroy();
  await isWell();
});

test("slow, half and nonsense requests hold nobody up", async () => {
  const half = [];
  for (let i = 0; i < 200; i++) {
    const socket = connect(artery.port, "127.0.0.1");
    socket.on("error", () => {});
    socket.write(["GET /v1/join HTTP/1.1\r\nHost:", "G", "\x16\x03\x01\x02\x00", "GET / HTTP/1.1\r\n" + "a: b\r\n".repeat(50), "PATCH /v1/apps/demo/calls/a/people/b HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{"][i % 5]);
    half.push(socket);
  }
  const began = Date.now();
  for (let i = 0; i < 20; i++) assert.equal((await artery.api("GET", "/calls")).status, 200);
  assert.ok(Date.now() - began < 1000, `${Date.now() - began} ms`);
  for (const [text, status] of [["GET /up HTTP/9.9\r\n\r\n", /^HTTP\/1.1 (400|505)/], [`GET /${"x".repeat(100_000)} HTTP/1.1\r\nHost: x\r\n\r\n`, /^HTTP\/1.1 4|^$/], ["\0\0\0\0\r\n\r\n", /^HTTP\/1.1 400|^$/], ["GET /up HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n", /^HTTP\/1.1 400/]]) {
    const socket = connect(artery.port, "127.0.0.1");
    let got = "";
    socket.on("data", (data) => (got += data));
    socket.on("error", () => {});
    socket.write(text);
    await Promise.race([new Promise((done) => socket.on("close", done)), sleep(1500)]);
    assert.match(got, status, text.slice(0, 40));
    socket.destroy();
  }
  for (const socket of half) socket.destroy();
  await isWell();
});

test("a crowd that never shows a pass is sent away after ten seconds, and people still get in", async () => {
  const crowd = Array.from({ length: 300 }, raw);
  await Promise.all(crowd.map((it) => it.isOpen));
  const began = Date.now();
  (await joinBare(artery, pass("crowded", "eve"))).close();
  assert.ok(Date.now() - began < 1000);
  await Promise.all(crowd.map((it) => it.closed));
  assert.ok(Date.now() - began < 16_000);
  await isWell();
});

test("too many messages at once end only the one who sent them", async () => {
  const it = await joinBare(artery, pass("quiet", "eve"));
  for (let i = 0; i < 1000; i++) it.say({ type: "ping" });
  assert.equal((await it.next("error")).code, "too-fast");
  assert.equal(await it.closed, 1013);
  await isWell();
});

test("messages of every wrong sort get an error and a close, never a silence", async () => {
  for (const text of ["", "x", "[]", "null", "{}", '{"type":"fly"}', '{"type":"offer"}', '{"type":"offer","id":1,"sdp":"v=0","sends":[],"wants":[]}', `{"type":"mute","track":"${"x".repeat(100_000)}"}`, '{"type":"join","pass":"again"}', "[".repeat(200_000), '{"type":"ping"}{"type":"ping"}']) {
    const it = await joinBare(artery, pass("quiet", "eve"));
    it.say(text);
    assert.match((await it.next("error")).code, /^bad-/, text.slice(0, 60));
    assert.equal(await it.closed, 4000);
  }
  await isWell();
});

test("a storm of datagrams from strangers gets no answer, and nobody notices", async () => {
  const stranger = createSocket("udp4");
  let answers = 0;
  stranger.on("message", () => answers++);
  await new Promise((done) => stranger.bind(0, "127.0.0.1", done));
  const before = memory();
  const count = 60_000;
  for (let i = 0; i < count; i++) {
    const packet = randomBytes(1 + Math.floor(next() * 1400));
    // Half look like STUN, DTLS, RTP or RTCP at first sight.
    const heads = [[0, 1, 0, 8, 0x21, 0x12, 0xa4, 0x42], [1, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42], [22, 254, 253, 0, 0], [0x80, 111], [0x80, 200], [23, 254, 253, 0, 1]];
    if (i % 2) for (const [n, byte] of heads[Math.floor(next() * heads.length)].entries()) if (n < packet.length) packet[n] = byte;
    stranger.send(packet, artery.mediaPort, "127.0.0.1");
    if (i % 200 === 0) await sleep(1);
  }
  await isWell();
  await sleep(300);
  const { packets_from_strangers_total: strangers } = await artery.metrics();
  console.log(`    ${strangers} of ${count} arrived; memory went from ${before.toFixed(0)} to ${memory().toFixed(0)} MB`);
  assert.equal(answers, 0);
  assert.ok(strangers > count / 4);
  assert.ok(memory() < before + 30);
  stranger.close();
});

test("a flood of datagrams from strangers doesn't make the calls look busy", async () => {
  const strangers = await Promise.all(Array.from({ length: 4 }, async () => {
    const socket = createSocket("udp4");
    await new Promise((done) => socket.connect(artery.mediaPort, "127.0.0.1", done));
    return socket;
  }));
  const packet = randomBytes(60);
  const [first, began, seen] = [await artery.metrics(), Date.now(), []];
  while (Date.now() - began < 3000) {
    await Promise.all(strangers.map((it) => new Promise((done) => { for (let i = 0; i < 250; i++) it.send(packet, i === 249 ? done : () => {}); })));
    if (Date.now() - began > 1000 + 250 * seen.length) seen.push((await artery.metrics()).busy_thousandths);
  }
  const rate = ((await artery.metrics()).packets_from_strangers_total - first.packets_from_strangers_total) / 3;
  for (const it of strangers) it.close();
  console.log(`    ${rate.toFixed(0)} a second, and at most ${Math.max(...seen)} thousandths busy`);
  // Beyond 750 nobody new gets in. Each datagram takes about 3 microseconds, which would be 3 thousandths for a thousand.
  assert.ok(rate > 20_000, `only ${rate} a second`);
  assert.ok(Math.max(...seen) < 30 + rate / 1000, `${seen}`);
  await isWell();
});

/** A TCP connection to the media port, that says when it was closed. */
function mediaLine(bytes) {
  const line = connect(artery.mediaPort, "127.0.0.1");
  const it = { line, answered: 0, closed: new Promise((done) => line.on("close", () => done(true))) };
  line.on("error", () => {});
  line.on("data", (data) => (it.answered += data.length));
  if (bytes) line.write(bytes);
  return it;
}
const framed = (packet) => Buffer.concat([Buffer.from([packet.length >> 8, packet.length & 255]), packet]);

test("nonsense over TCP to the media port gets no answer, and its connection is closed", async () => {
  const tooLong = await Promise.all([mediaLine(Buffer.from([0xff, 0xff, 1])), mediaLine("GET / HTTP/1.1\r\nHost: x\r\n\r\n")].map((it) => Promise.race([it.closed, sleep(3000)])));
  assert.deepEqual(tooLong, [true, true]);
  const lines = Array.from({ length: 30 }, () => mediaLine());
  for (let round = 0; round < 40; round++) {
    for (const { line } of lines) {
      if (line.destroyed) continue;
      const packet = randomBytes(Math.floor(next() * 1400));
      // Some of them look like STUN, DTLS or media, and some come in pieces.
      if (packet.length && next() < 0.7) packet[0] = [0, 1, 20, 22, 128, 144][Math.floor(next() * 6)];
      const whole = framed(packet);
      const cut = Math.floor(next() * whole.length);
      line.write(whole.subarray(0, cut));
      line.write(whole.subarray(cut));
    }
    if (round % 10 === 0) await isWell();
    await sleep(10);
  }
  assert.equal(lines.reduce((sum, it) => sum + it.answered, 0), 0);
  for (const { line } of lines) line.destroy();
});

test("a crowd of silent TCP connections to the media port makes room for new ones, and is sent away", async () => {
  const lines = Array.from({ length: 300 }, () => mediaLine());
  await sleep(1000);
  await isWell();
  assert.ok(openFiles() < descriptors + 80, `${openFiles()} descriptors`);
  const all = await Promise.race([Promise.all(lines.map((it) => it.closed)), sleep(16_000)]);
  assert.ok(all, "some were still open after sixteen seconds");
});

/** Somebody who joined, and their connection for media over TCP, which Artery knows is theirs. */
async function withLine(t, call, person) {
  const it = await joinBare(artery, pass(call, person));
  const sdp = sdpOf([["audio", "recvonly"]]);
  it.say({ type: "offer", id: 1, sdp, sends: [], wants: [{ mid: "0", track: "" }] });
  const answer = await it.next(["answer", "error"]);
  const [, name] = answer.sdp.match(/a=ice-ufrag:(\S+)/);
  // The user name of a check says whom it's for.
  const user = Buffer.from(`${name}:abcd`);
  const padded = Buffer.concat([user, Buffer.alloc(-user.length & 3)]);
  const head = Buffer.from([0, 1, 0, padded.length + 4, 0x21, 0x12, 0xa4, 0x42]);
  const open = () => {
    const made = mediaLine(framed(Buffer.concat([head, randomBytes(12), Buffer.from([0, 6, 0, user.length]), padded])));
    t.after(() => made.line.destroy());
    return made;
  };
  const line = open();
  await sleep(300);
  return { it, line, open };
}

test("a TCP connection for media ends when the person it was for has left, whatever still comes through it", async (t) => {
  for (const how of ["leaves", "is put out"]) {
    const { it, line } = await withLine(t, "lines", "eve");
    // It's known by now, and isn't closed as a stranger's.
    const busy = setInterval(() => line.line.write(Buffer.from([0, 0, 0, 1, 0x80])), 50);
    assert.equal(await Promise.race([line.closed, sleep(11_000)]), undefined);
    if (how === "leaves") it.close();
    else assert.equal((await artery.api("DELETE", "/calls/lines")).status, 204);
    const isClosed = await Promise.race([line.closed, sleep(2000)]);
    clearInterval(busy);
    assert.equal(isClosed, true, how);
  }
  await isWell();
});

test("a flood of tiny packets over TCP holds nobody up", async (t) => {
  const { it, line, open } = await withLine(t, "flood", "eve");
  const lines = [line, open(), open(), open()];
  const tiny = Buffer.concat(Array.from({ length: 20_000 }, () => Buffer.from([0, 1, 0x80])));
  let isOver = false;
  t.after(() => (isOver = true));
  const floods = lines.map(async ({ line }) => { while (!isOver) await new Promise((done) => line.write(tiny, done)); });
  const waits = [];
  for (let i = 0; i < 40; i++) {
    const began = performance.now();
    maya.say({ type: "ping" });
    await maya.next("pong", 5000);
    waits.push(performance.now() - began);
    await sleep(25);
  }
  isOver = true;
  for (const { line } of lines) line.destroy();
  await Promise.all(floods);
  waits.sort((a, b) => a - b);
  console.log(`    the others waited ${waits[20].toFixed(1)} ms at the median, and ${waits.at(-1).toFixed(1)} at most`);
  assert.ok(waits[20] < 20, `${waits[20]} ms`);
  it.close();
  // While it's that busy nobody new is let in, which `joinBare` waits out. The next test's people don't.
  (await joinBare(artery, pass("after the flood", "ada"))).close();
  await isWell();
});

test("somebody in the call who encrypts nonsense as it should be disturbs nobody", async () => {
  const folder = new URL("./load", import.meta.url);
  // Never waiting for these in a way that stops this process: the people here have to answer Artery's pings meanwhile.
  const run = promisify(execFile);
  if (!process.env.LOAD) await run("go", ["build", "-o", "load", "."], { cwd: folder });
  const before = memory();
  const ran = await run(process.env.LOAD ?? "./load", ["-insider", "-url", `${artery.url.replace("http", "ws")}/v1/join`, "-secret", SECRET, "-pid", artery.pid], { cwd: folder });
  console.log(`    ${ran.stdout.trim()}; memory went from ${before.toFixed(0)} to ${memory().toFixed(0)} MB`);
  assert.ok(memory() < before + 30);
  await isWell();
});

test("one address can hold only so many connections, and the others don't notice", async () => {
  const from = (address) => ({ "x-forwarded-for": `198.51.100.99, ${address}` });
  const crowd = await Promise.all(Array.from({ length: 100 }, () => joinBare(artery, undefined, null, from("203.0.113.7"))));
  const extra = await joinBare(artery, undefined, null, from("203.0.113.7"));
  assert.equal((await extra.next("error")).code, "too-many-connections");
  assert.equal(await extra.closed, 1013);
  const other = await joinBare(artery, pass("quiet", "ada"), undefined, from("203.0.113.8"));
  other.close();
  // Room comes back as they go.
  for (const it of crowd) it.close();
  await Promise.all(crowd.map((it) => it.closed));
  await until("there's room again", async () => {
    try { const it = await joinBare(artery, pass("quiet", "bo"), undefined, from("203.0.113.7")); it.close(); return true; } catch { return false; }
  });
  await isWell();
});
