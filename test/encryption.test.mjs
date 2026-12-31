// The encryption between people, without a browser: published examples first, then a server that tries things. Whoever holds
// a `Keyring` here has all that a browser has, and whoever holds only the texts and frames has all that Artery has.
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { FrameKey, MAX_COUNTER, Opener, Seen, Sealer, clearBytes, decodeHeader, deriveKey, encodeHeader } from "../client/src/frames.ts";
import { KINDS, Keyring } from "../client/src/keys.ts";
import { XWing } from "../client/src/xwing.ts";
import { WRONG, announced } from "./lib/keys.mjs";

const fromClient = createRequire(new URL("../client/package.json", import.meta.url));
const { CipherSuite, HkdfSha256 } = await import(pathToFileURL(fromClient.resolve("@hpke/core")).href);
const { ml_kem768_x25519 } = await import(pathToFileURL(fromClient.resolve("@noble/post-quantum/hybrid.js")).href);
const { ml_kem768 } = await import(pathToFileURL(fromClient.resolve("@noble/post-quantum/ml-kem.js")).href);

const vectors = (name) => JSON.parse(readFileSync(new URL(`vectors/${name}.json`, import.meta.url), "utf8"));
const bytes = (hex) => Uint8Array.from(Buffer.from(hex, "hex"));
const hex = (value) => Buffer.from(value).toString("hex");
const refused = (why) => (error) => error.why === why || assert.fail(`refused as ${error.why ?? error.stack}, and not as ${why}`);

test("SFrame: the headers of RFC 9605", () => {
  const { header } = vectors("sframe");
  assert.equal(header.length, 289);
  for (const { kid, ctr, encoded } of header) {
    const key = BigInt(kid), counter = BigInt(ctr);
    assert.equal(hex(encodeHeader(key, counter)), encoded);
    assert.deepEqual(decodeHeader(bytes(encoded)), { key, counter, size: encoded.length / 2 });
  }
});

test("SFrame: the keys and frames of RFC 9605, in suite 5", async () => {
  const { sframe } = vectors("sframe");
  assert.equal(sframe.length, 1);
  for (const v of sframe) {
    const kid = BigInt(v.kid), counter = BigInt(v.ctr);
    const derived = await deriveKey(bytes(v.base_key), kid);
    assert.equal(hex(derived.key), v.sframe_key);
    assert.equal(hex(derived.salt), v.sframe_salt);
    assert.equal(hex(await (await FrameKey.from(bytes(v.base_key), kid, "encrypt")).lock(counter, bytes(v.metadata), bytes(v.pt))), v.ct);
    const { content } = await (await FrameKey.from(bytes(v.base_key), kid, "decrypt")).open(bytes(v.metadata), bytes(v.ct));
    assert.equal(hex(content), v.pt);
  }
});

test("X-Wing: the examples of its draft", () => {
  for (const v of vectors("xwing").xwing) {
    const { publicKey, secretKey } = ml_kem768_x25519.keygen(bytes(v.seed));
    assert.equal(hex(publicKey), v.pk);
    const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(publicKey, bytes(v.eseed));
    assert.equal(hex(cipherText), v.ct);
    assert.equal(hex(sharedSecret), v.ss);
    assert.equal(hex(ml_kem768_x25519.decapsulate(cipherText, secretKey)), v.ss);
  }
});

test("ML-KEM-768: Wycheproof's examples, the bad ones refused", () => {
  const { decaps, encaps } = vectors("mlkem");
  for (const v of decaps) {
    const open = () => hex(ml_kem768.decapsulate(bytes(v.c), ml_kem768.keygen(bytes(v.seed)).secretKey));
    if (v.result === "valid") assert.equal(open(), v.K, `${v.tcId}`);
    else assert.throws(open, `${v.tcId}`);
  }
  for (const v of encaps) {
    const lock = () => ml_kem768.encapsulate(bytes(v.ek), bytes(v.m));
    if (v.result === "valid") assert.deepEqual([hex(lock().cipherText), hex(lock().sharedSecret)], [v.c, v.K], `${v.tcId}`);
    else assert.throws(lock, `${v.tcId}`);
  }
});

/** The published examples for X-Wing in HPKE use ChaCha20, which calls here don't. The rest is the same. */
const chacha = {
  id: 0x0003, keySize: 32, nonceSize: 12, tagSize: 16,
  createEncryptionContext: (key) => ({
    async seal(iv, data, aad) {
      const it = createCipheriv("chacha20-poly1305", Buffer.from(key), Buffer.from(iv), { authTagLength: 16 });
      it.setAAD(Buffer.from(aad), { plaintextLength: data.byteLength });
      return Uint8Array.from(Buffer.concat([it.update(Buffer.from(data)), it.final(), it.getAuthTag()])).buffer;
    },
    async open(iv, data, aad) {
      const all = Buffer.from(data);
      const it = createDecipheriv("chacha20-poly1305", Buffer.from(key), Buffer.from(iv), { authTagLength: 16 });
      it.setAAD(Buffer.from(aad), { plaintextLength: all.length - 16 });
      it.setAuthTag(all.subarray(-16));
      return Uint8Array.from(Buffer.concat([it.update(all.subarray(0, -16)), it.final()])).buffer;
    },
  }),
};

test("HPKE: the examples for X-Wing with HKDF-SHA256, both ways", async () => {
  const { hpke } = vectors("hpke");
  assert.equal(hpke.length, 1);
  for (const v of hpke) {
    const suite = new CipherSuite({ kem: XWing, kdf: new HkdfSha256(), aead: chacha });
    const recipientKey = await XWing.deserializePrivateKey(bytes(v.skRm));
    const recipientPublicKey = await XWing.deserializePublicKey(bytes(v.pkRm));
    const info = bytes(v.info);
    const theirs = await suite.createRecipientContext({ recipientKey, enc: bytes(v.enc), info });
    const ours = await suite.createSenderContext({ recipientPublicKey, info, ekm: bytes(v.ikmE).buffer });
    assert.equal(hex(ours.enc), v.enc);
    assert.ok(v.encryptions.length > 0);
    for (const e of v.encryptions) {
      assert.equal(hex(await ours.seal(bytes(e.pt), bytes(e.aad))), e.ct);
      assert.equal(hex(await theirs.open(bytes(e.ct), bytes(e.aad))), e.pt);
    }
  }
});

const PLACE = { app: "demo", call: "kitchen" };
/** People in a call, each knowing all the others, and what Artery saw of it. */
async function people(names, options = {}) {
  const all = [];
  const seen = [];
  for (const name of names) all.push({ name, ring: await Keyring.make({ ...PLACE, person: name }, options.vouchers, options.clock) });
  for (const one of all) one.keys = await one.ring.announce(await options.vouch?.(one));
  for (const one of all) for (const other of all) if (one !== other) await one.ring.meet(other.name, other.name, other.keys);
  seen.push(...all.map((one) => one.keys));
  const everybody = Object.fromEntries(all.map((one) => [one.name, one]));
  /** Somebody makes a new key and everybody they know takes it. */
  const turn = async (name, uses = true) => {
    const { number, boxes } = await everybody[name].ring.turn();
    seen.push(...boxes.map(({ box }) => box));
    for (const { to, box } of boxes) await everybody[to].ring.receive(name, number, box);
    if (uses) everybody[name].ring.use(number);
    return { number, boxes };
  };
  return { ...everybody, turn, seen };
}
const text = (value) => new TextEncoder().encode(value);
const picture = (isWhole, size = 200) => Uint8Array.from({ length: size }, (_, i) => (i === 0 ? (isWhole ? 0x10 : 0x11) : (i * 7) & 255));

test("everybody opens what each one sends, of every kind", async () => {
  const { maya, leo, ada, turn } = await people(["maya", "leo", "ada"]);
  for (const name of ["maya", "leo", "ada"]) await turn(name);
  for (const kind of KINDS) for (const isWhole of [true, false]) {
    const frame = kind.startsWith("v") || kind.endsWith("d") ? text("hello") : picture(isWhole);
    const sealed = await maya.ring.lock(kind, frame);
    assert.deepEqual(await leo.ring.open("maya", kind, sealed), frame);
    assert.deepEqual(await ada.ring.open("maya", kind, sealed), frame);
    // What's in the clear is the start of a picture, and nothing else.
    const clear = clearBytes(kind === "camera" || kind === "screen", frame);
    assert.equal(clear, frame.length === 5 ? 0 : isWhole ? 10 : 3);
    assert.ok(!Buffer.from(sealed).includes(Buffer.from(frame.slice(clear, clear + 4))));
  }
  assert.equal(await maya.ring.safetyCode(), await leo.ring.safetyCode());
  assert.match(await ada.ring.safetyCode(), /^(\d{5} ){11}\d{5}$/);
});

test("without a key nothing is sent, and nothing is let through as it is", async () => {
  const { maya, leo } = await people(["maya", "leo"]);
  await assert.rejects(maya.ring.lock("voice", text("hello")), refused("no-key"));
  for (const frame of [text("hello"), new Uint8Array(0), new Uint8Array(1), Uint8Array.of(0xff), Uint8Array.of(0xff, 1, 2)]) await assert.rejects(leo.ring.open("maya", "voice", frame));
});

test("a frame that was changed anywhere is refused, its readable start included", async () => {
  const { maya, leo, turn } = await people(["maya", "leo"]);
  await turn("maya");
  for (const [kind, frame] of [["voice", text("a quiet word")], ["camera", picture(true, 60)], ["screen", picture(false, 60)]]) {
    const sealed = await maya.ring.lock(kind, frame);
    for (let i = 0; i < sealed.length; i++) for (const bit of [1, 128]) {
      const changed = sealed.slice();
      changed[i] ^= bit;
      await assert.rejects(leo.ring.open("maya", kind, changed), `byte ${i} of a ${kind}`);
    }
    for (let i = 0; i < sealed.length; i++) await assert.rejects(leo.ring.open("maya", kind, sealed.slice(0, i)), `${kind} cut at ${i}`);
    await assert.rejects(leo.ring.open("maya", kind, Uint8Array.from([...sealed, 0])));
    assert.deepEqual(await leo.ring.open("maya", kind, sealed), frame, "the attempts didn't use the frame up");
  }
});

test("a frame opens once, whatever came between, and frames may overtake each other", async () => {
  const { maya, leo, turn } = await people(["maya", "leo"]);
  await turn("maya");
  const frames = [];
  for (let i = 0; i < 40; i++) frames.push(await maya.ring.lock("voice", text(`word ${i}`)));
  const order = [3, 1, 0, 2, 9, 8, 30, 12, 39, 11];
  for (const i of order) assert.deepEqual(await leo.ring.open("maya", "voice", frames[i]), text(`word ${i}`));
  for (const i of order) await assert.rejects(leo.ring.open("maya", "voice", frames[i]), refused("repeated"));
  // Twice at the same moment is still twice.
  const both = await Promise.allSettled([leo.ring.open("maya", "voice", frames[20]), leo.ring.open("maya", "voice", frames[20])]);
  assert.deepEqual(both.map((it) => it.status).sort(), ["fulfilled", "rejected"]);
  // Long after the rest, an old one that never came is refused as well.
  let last;
  for (let i = 0; i < 1100; i++) last = await maya.ring.lock("voice", text("more"));
  await leo.ring.open("maya", "voice", last);
  await assert.rejects(leo.ring.open("maya", "voice", frames[4]), refused("repeated"));
});

test("the numbers that were seen agree with a plain set", () => {
  const seen = new Seen(), plain = new Set();
  let newest = -1, state = 7;
  for (let i = 0; i < 50_000; i++) {
    state = (state * 1103515245 + 12345) % 2147483648;
    const counter = Math.max(0, newest + (state % 100 === 0 ? 2000 : (state >> 8) % 12) - 6 - (state % 37 === 0 ? 1200 : 0));
    const known = plain.has(counter) || newest - counter >= 1024;
    assert.equal(seen.has(BigInt(counter)), known, `${counter} after ${newest}`);
    if (!known) { seen.add(BigInt(counter)); plain.add(counter); newest = Math.max(newest, counter); }
  }
});

test("no key and number are used twice, among kinds, frames at once, and new keys", async () => {
  const { maya, turn } = await people(["maya", "leo"]);
  const used = new Set();
  for (let round = 0; round < 4; round++) {
    await turn("maya");
    const sealed = await Promise.all(Array.from({ length: 200 }, async (_, i) => maya.ring.lock(i % 2 ? "voice" : "screen-sound", text("x"))));
    for (const frame of sealed) { const { key, counter } = decodeHeader(frame); used.add(`${key}/${counter}`); }
  }
  assert.equal(used.size, 800);
  const again = await Keyring.make({ ...PLACE, person: "maya" });
  assert.notEqual(again.identity, maya.ring.identity, "whoever loads the page again begins with other keys");
});

test("one who sends a frame as somebody else's, or as another kind, is found out", async () => {
  const { maya, leo, turn } = await people(["maya", "leo", "ada"]);
  await turn("maya");
  await turn("ada");
  const voice = await maya.ring.lock("voice", text("mine"));
  await assert.rejects(leo.ring.open("ada", "voice", voice), refused("changed"));
  for (const kind of ["screen-sound", "camera", "screen"]) await assert.rejects(leo.ring.open("maya", kind, voice));
  await assert.rejects(leo.ring.open("nobody", "voice", voice), refused("no-key"));
  assert.deepEqual(await leo.ring.open("maya", "voice", voice), text("mine"));
});

test("whoever comes late can't open what was sent before", async () => {
  const { maya, leo, turn } = await people(["maya", "leo"]);
  await turn("maya");
  const before = await maya.ring.lock("voice", text("before eve"));
  const eve = await Keyring.make({ ...PLACE, person: "eve" });
  for (const one of [maya, leo]) { await one.ring.meet("eve", "eve", await eve.announce()); await eve.meet(one.name, one.name, one.keys); }
  const during = await maya.ring.lock("voice", text("while the new key is on its way"));
  const { number, boxes } = await maya.ring.turn();
  for (const { to, box } of boxes) await (to === "eve" ? eve : leo.ring).receive("maya", number, box);
  maya.ring.use(number);
  const after = await maya.ring.lock("voice", text("after"));
  for (const frame of [before, during]) await assert.rejects(eve.open("maya", "voice", frame), refused("no-key"));
  assert.deepEqual(await eve.open("maya", "voice", after), text("after"));
  // The others lose nothing over it.
  for (const [frame, said] of [[before, "before eve"], [during, "while the new key is on its way"], [after, "after"]]) assert.deepEqual(await leo.ring.open("maya", "voice", frame), text(said));
});

test("whoever left can't open what's sent after, whatever Artery gives them", async () => {
  const { maya, leo, ada, turn } = await people(["maya", "leo", "ada"]);
  await turn("maya");
  await ada.ring.open("maya", "voice", await maya.ring.lock("voice", text("all three")));
  maya.ring.forget("ada");
  leo.ring.forget("ada");
  const { number, boxes } = await turn("maya");
  assert.deepEqual(boxes.map((b) => b.to), ["leo"]);
  const after = await maya.ring.lock("voice", text("only leo"));
  await assert.rejects(ada.ring.open("maya", "voice", after), refused("no-key"));
  await assert.rejects(ada.ring.receive("maya", number, boxes[0].box), refused("changed"));
  assert.deepEqual(await leo.ring.open("maya", "voice", after), text("only leo"));
  // And nobody listens to her any more.
  const { number: hers } = await ada.ring.turn();
  ada.ring.use(hers);
  await assert.rejects(leo.ring.open("ada", "voice", await ada.ring.lock("voice", text("still here"))), refused("no-key"));
});

test("an older key opens what was on its way for ten seconds, and then no more", async () => {
  let now = 1_000_000;
  const { maya, leo, turn } = await people(["maya", "leo"], { clock: () => now });
  await turn("maya");
  const [one, two] = [await maya.ring.lock("voice", text("one")), await maya.ring.lock("voice", text("two"))];
  await turn("maya");
  now += 9_900;
  assert.deepEqual(await leo.ring.open("maya", "voice", one), text("one"));
  now += 200;
  await assert.rejects(leo.ring.open("maya", "voice", two), refused("no-key"));
});

test("a locked key is good for one sender, one receiver, one number and once", async () => {
  const { maya, leo, ada, turn } = await people(["maya", "leo", "ada"]);
  const { number, boxes } = await maya.ring.turn();
  const forLeo = boxes.find((b) => b.to === "leo").box;
  await assert.rejects(ada.ring.receive("maya", number, forLeo), refused("changed"));
  await assert.rejects(leo.ring.receive("ada", number, forLeo), refused("changed"));
  await assert.rejects(leo.ring.receive("maya", number + 1, forLeo), refused("changed"));
  await assert.rejects(leo.ring.receive("eve", number, forLeo), refused("unknown"));
  for (const wrong of ["", "~", "~~", `${forLeo}~`, `${forLeo}~x`, forLeo.slice(0, -1), `${forLeo.slice(0, -4)}AAAA`, `A${forLeo.slice(1)}`]) await assert.rejects(leo.ring.receive("maya", number, wrong), wrong.slice(0, 20));
  for (const wrong of [0, -1, 1.5, NaN, 2 ** 50]) await assert.rejects(leo.ring.receive("maya", wrong, forLeo), refused("malformed"));
  assert.equal(await leo.ring.receive("maya", number, forLeo), true);
  assert.equal(await leo.ring.receive("maya", number, forLeo), false, "again is no news");
  await turn("maya");
  assert.equal(await leo.ring.receive("maya", number, forLeo), false, "an old one can't come back");
});

test("somebody given another device by the server keeps their numbers, so old keys stay old", async () => {
  const { maya, leo, turn } = await people(["maya", "leo"]);
  const first = await turn("maya");
  const old = await maya.ring.lock("voice", text("said once"));
  assert.deepEqual(await leo.ring.open("maya", "voice", old), text("said once"));
  leo.ring.forget("maya");
  await leo.ring.meet("maya-2", "maya", maya.keys);
  assert.equal(await leo.ring.receive("maya-2", first.number, first.boxes[0].box), false);
  await assert.rejects(leo.ring.open("maya-2", "voice", old), refused("no-key"));
  await assert.rejects(leo.ring.meet("maya-3", "maya", maya.keys), refused("repeated"));
  await assert.rejects(leo.ring.meet("mirror", "leo", leo.keys), refused("repeated"));
});

test("keys that don't belong together, or to this person and call, are refused", async () => {
  const { maya } = await people(["maya", "leo"]);
  const eve = await (await Keyring.make({ ...PLACE, person: "maya" })).announce();
  const fresh = () => Keyring.make({ ...PLACE, person: "ada" });
  const [v, sign, lock, proof, end] = maya.keys.split("~");
  const [, eveSign, eveLock, eveProof] = eve.split("~");
  for (const [mixed, why] of [[[v, sign, eveLock, proof, end], "unproven"], [[v, eveSign, lock, proof, end], "unproven"], [[v, sign, lock, eveProof, end], "unproven"], [["2", sign, lock, proof, end], "malformed"], [[v, sign, lock, proof, end, ""], "malformed"], [[v, sign, lock], "malformed"], [[v, lock, sign, proof, end], "malformed"]])
    await assert.rejects(fresh().then((ring) => ring.meet("maya", "maya", mixed.join("~"))), refused(why));
  await assert.rejects(fresh().then((ring) => ring.meet("maya", "leo", maya.keys)), refused("unproven"));
  await assert.rejects(fresh().then((ring) => ring.meet("maya", "maya", undefined)), refused("malformed"));
  for (const place of [{ app: "other", call: "kitchen" }, { app: "demo", call: "garden" }]) await assert.rejects(Keyring.make({ ...place, person: "ada" }).then((ring) => ring.meet("maya", "maya", maya.keys)), refused("unproven"));
});

test("somebody whose key nothing can be locked for is refused as they're met, and the others go on", async () => {
  const { maya, leo, turn } = await people(["maya", "leo"]);
  // Made in the same way, a good one is taken.
  await maya.ring.meet("ada", "ada", await announced({ ...PLACE, person: "ada" }));
  maya.ring.forget("ada");
  for (const wrong of WRONG) await assert.rejects(maya.ring.meet("eve", "eve", await announced({ ...PLACE, person: "eve" }, { wrong })), refused("malformed"), wrong);
  assert.deepEqual(maya.ring.devices, ["leo"]);
  await turn("maya");
  assert.deepEqual(await leo.ring.open("maya", "voice", await maya.ring.lock("voice", text("still here"))), text("still here"));
});

test("keys that wait at the same time are used in their order, and never an older one after a newer", async () => {
  const { maya, turn } = await people(["maya", "leo"]);
  const turnOf = async () => Number(decodeHeader(await maya.ring.lock("voice", text("x"))).key >> 2n);
  const [one, two, three] = [await turn("maya", false), await turn("maya", false), await turn("maya", false)];
  maya.ring.use(one.number);
  assert.equal(await turnOf(), one.number);
  maya.ring.use(three.number);
  maya.ring.use(two.number);
  assert.equal(await turnOf(), three.number);
});

/** An Artery that puts itself between two people, with keys of its own for each. */
async function between(options = {}) {
  const make = (person, own) => Keyring.make({ ...PLACE, person }, own ? undefined : options.vouchers);
  const [maya, leo, asMaya, asLeo] = [await make("maya"), await make("leo"), await make("maya", true), await make("leo", true)];
  await maya.meet("leo", "leo", await asLeo.announce(options.stolen?.leo));
  await leo.meet("maya", "maya", await asMaya.announce(options.stolen?.maya));
  await asLeo.meet("maya", "maya", await maya.announce());
  await asMaya.meet("leo", "leo", await leo.announce());
  return { maya, leo, asMaya, asLeo };
}

test("a server that swaps keys hears the call, and the safety codes differ", async () => {
  const { maya, leo, asMaya, asLeo } = await between();
  const one = await maya.turn();
  await asLeo.receive("maya", one.number, one.boxes[0].box);
  maya.use(one.number);
  const heard = await asLeo.open("maya", "voice", await maya.lock("voice", text("a secret")));
  assert.deepEqual(heard, text("a secret"), "this is why the code matters");
  const two = await asMaya.turn();
  await leo.receive("maya", two.number, two.boxes[0].box);
  asMaya.use(two.number);
  assert.deepEqual(await leo.open("maya", "voice", await asMaya.lock("voice", heard)), text("a secret"));
  assert.notEqual(await maya.safetyCode(), await leo.safetyCode());
});

test("somebody that the server adds in silence changes the safety code", async () => {
  const { maya, leo } = await people(["maya", "leo"]);
  const before = await maya.ring.safetyCode();
  await maya.ring.meet("ghost", "ghost", await (await Keyring.make({ ...PLACE, person: "ghost" })).announce());
  assert.notEqual(await maya.ring.safetyCode(), before);
  assert.equal(await leo.ring.safetyCode(), before);
  maya.ring.forget("ghost");
  assert.equal(await maya.ring.safetyCode(), before);
});

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const voucher = publicKey.export({ format: "jwk" });
const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
/** What an app's server does. */
function vouch(person, keys, { claims = {}, header = { alg: "EdDSA" }, key = privateKey } = {}) {
  const body = `${part(header)}.${part({ iss: PLACE.app, call: PLACE.call, sub: person, keys, exp: Math.floor(Date.now() / 1000) + 3600, ...claims })}`;
  return `${body}.${sign(null, Buffer.from(body), key).toString("base64url")}`;
}

test("where keys are vouched for, a server that swaps them is refused", async () => {
  const vouchers = [voucher];
  const { maya, turn, leo } = await people(["maya", "leo"], { vouchers, vouch: ({ name, ring }) => vouch(name, ring.identity) });
  await turn("maya");
  assert.deepEqual(await leo.ring.open("maya", "voice", await maya.ring.lock("voice", text("hello"))), text("hello"));
  await assert.rejects(between({ vouchers }), refused("unvouched"));
  // Nor does it help to put a real person's voucher beside other keys.
  const stolen = { leo: vouch("leo", leo.ring.identity), maya: vouch("maya", maya.ring.identity) };
  await assert.rejects(between({ vouchers, stolen }), refused("unvouched"));
});

test("a voucher counts only if every part of it is right", async () => {
  const them = await Keyring.make({ ...PLACE, person: "maya" });
  const other = generateKeyPairSync("ed25519").privateKey;
  const good = vouch("maya", them.identity);
  const attempt = async (jwt, vouchers = [voucher]) => (await Keyring.make({ ...PLACE, person: "leo" }, vouchers)).meet("maya", "maya", await them.announce(jwt));
  await attempt(good);
  await attempt(good, [generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }), voucher]);
  const now = Math.floor(Date.now() / 1000);
  const [h, b, s] = good.split(".");
  const wrong = [
    "", "a.b.c", `${h}.${b}.`, `${h}.${b}`, `${h}.${b}.${s}.x`, `${part({ alg: "none" })}.${b}.`, `${h}.${part({})}.${s}`,
    vouch("maya", them.identity, { key: other }), vouch("maya", them.identity, { header: { alg: "HS256" } }), vouch("maya", them.identity, { header: { alg: "EdDSA", crit: ["x"] } }),
    ...[{ iss: "other" }, { call: "garden" }, { sub: "leo" }, { keys: "x" }, { exp: now - 1 }, { exp: "later" }, { exp: undefined }, { keys: undefined }].map((claims) => vouch("maya", them.identity, { claims })),
  ];
  for (const jwt of wrong) await assert.rejects(attempt(jwt), refused("unvouched"), jwt);
  await assert.rejects(attempt(good, []), refused("unvouched"), "nobody is trusted");
});

test("what Artery sees holds no key that opens a frame", async () => {
  const real = crypto.getRandomValues;
  const secrets = [];
  crypto.getRandomValues = function (into) { const made = real.call(crypto, into); if (made.length === 32) secrets.push(made.slice()); return made; };
  try {
    const { maya, turn, seen } = await people(["maya", "leo", "ada"]);
    await turn("maya");
    const frame = await maya.ring.lock("voice", text("a secret"));
    const all = Buffer.concat([...seen.flatMap((it) => it.split("~").map((p) => Buffer.from(p, "base64url"))), Buffer.from(frame)]);
    assert.ok(secrets.length >= 1);
    for (const secret of secrets) assert.ok(!all.includes(Buffer.from(secret)));
    // Everything that went by, tried as a key.
    for (let i = 0; i + 32 <= Math.min(all.length, 3000); i++) await assert.rejects(new Opener(await FrameKey.from(Uint8Array.from(all.subarray(i, i + 32)), decodeHeader(frame).key, "decrypt")).open(new Uint8Array(0), frame));
  } finally { crypto.getRandomValues = real; }
});

test("any bytes at all are refused, as frames, keys and boxes, and nothing else breaks", async () => {
  const { maya, leo, turn } = await people(["maya", "leo"]);
  await turn("maya");
  const letters = "ABCabc019-_~.% é";
  let state = 99;
  const pick = (n) => (state = (state * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 3000; i++) {
    const frame = Uint8Array.from({ length: pick(60) }, () => pick(256));
    await assert.rejects(leo.ring.open("maya", KINDS[pick(4)], frame), (e) => typeof e.why === "string");
    const words = Array.from({ length: pick(30) }, () => letters[pick(letters.length)]).join("");
    await assert.rejects(leo.ring.receive("maya", 2 + pick(5), words), (e) => typeof e.why === "string");
    await assert.rejects(leo.ring.meet("x", "x", pick(2) ? `1~${words}` : words), (e) => typeof e.why === "string");
  }
  assert.deepEqual(await leo.ring.open("maya", "voice", await maya.ring.lock("voice", text("still fine"))), text("still fine"));
});

test("a key stops long before its numbers could come round again", async () => {
  const key = await FrameKey.from(new Uint8Array(32), 1n, "encrypt");
  const sealer = new Sealer(key, MAX_COUNTER - 2n);
  const frames = [await sealer.lock(new Uint8Array(0), text("a")), await sealer.lock(new Uint8Array(0), text("a"))];
  assert.notEqual(hex(frames[0]), hex(frames[1]));
  for (let i = 0; i < 3; i++) await assert.rejects(sealer.lock(new Uint8Array(0), text("a")), refused("worn-out"));
});
