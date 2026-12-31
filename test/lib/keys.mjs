// Public keys made by hand, for what nobody's browser would send. The bytes that are signed are the ones of docs/encryption.md.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { ENCAPSULATED_BYTES, PUBLIC_BYTES, newKeyPair } from "../../client/src/xwing.ts";

export { ENCAPSULATED_BYTES };
const statement = (what, ...parts) => Buffer.concat([`artery ${what} 1`, ...parts].flatMap((part) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(Buffer.byteLength(part));
  return [length, Buffer.from(part)];
}));

/** Keys that prove themselves, with a public key for locking that's wrong in one of these ways, or right without one. */
export async function announced(place, { wrong, vouch = () => "" } = {}) {
  const lock = Buffer.from((await newKeyPair()).publicKey);
  // Its first 1184 bytes are ML-KEM's, with numbers of 12 bits that all have to be under 3329. The last 32 are a point of X25519.
  if (wrong === "a number that's too large") lock.fill(0xff, 0, 3);
  if (wrong === "all numbers too large") lock.fill(0xff, 0, 1152);
  if (wrong === "a point that gives nothing") lock.fill(0, PUBLIC_BYTES - 32);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const mine = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const id = createHash("sha256").update(statement("identity", place.app, place.call, place.person, mine, lock)).digest();
  const proof = sign(null, statement("proof", id), privateKey);
  return ["1", ...[mine, lock, proof].map((it) => it.toString("base64url")), vouch(id.toString("base64url"))].join("~");
}
export const WRONG = ["a number that's too large", "all numbers too large", "a point that gives nothing"];
