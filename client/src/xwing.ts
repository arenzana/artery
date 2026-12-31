// X-Wing, which is X25519 and ML-KEM-768 at once (draft-connolly-cfrg-xwing-kem-11), as HPKE wants it (RFC 9180, 4). The
// mathematics are noble's. This only passes bytes on.
import { Aes256Gcm, CipherSuite, HkdfSha256, type KemInterface } from "@hpke/core";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";

type Bytes = Uint8Array<ArrayBuffer>;
/** What HPKE calls a key: bytes that say what they are. WebCrypto has no X-Wing keys of its own. */
interface RawKey extends CryptoKey { readonly bytes: Bytes }

export const PUBLIC_BYTES = 1216;
export const PRIVATE_BYTES = 32;
export const ENCAPSULATED_BYTES = 1120;

const bytesOf = (value: ArrayBufferLike | ArrayBufferView): Bytes =>
  ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice() : new Uint8Array(value).slice();

function keyFrom(type: "public" | "private", bytes: Bytes): RawKey {
  const size = type === "public" ? PUBLIC_BYTES : PRIVATE_BYTES;
  if (bytes.length !== size) throw new TypeError(`An X-Wing ${type} key has ${size} bytes`);
  return { type, extractable: true, algorithm: { name: "X-Wing" }, usages: type === "public" ? [] : ["deriveBits"], bytes };
}

const isPair = (key: CryptoKey | CryptoKeyPair): key is CryptoKeyPair => "privateKey" in key;
const whole = (bytes: Uint8Array): ArrayBuffer => Uint8Array.from(bytes).buffer;

const xwing = {
  id: 0x647a,
  secretSize: 32,
  encSize: ENCAPSULATED_BYTES,
  publicKeySize: PUBLIC_BYTES,
  privateKeySize: PRIVATE_BYTES,
  serializePublicKey: async (key: CryptoKey) => whole((key as RawKey).bytes),
  deserializePublicKey: async (key: ArrayBufferLike | ArrayBufferView) => keyFrom("public", bytesOf(key)),
  serializePrivateKey: async (key: CryptoKey) => whole((key as RawKey).bytes),
  deserializePrivateKey: async (key: ArrayBufferLike | ArrayBufferView) => keyFrom("private", bytesOf(key)),
  async importKey(format: "raw" | "jwk", key: ArrayBuffer | JsonWebKey, isPublic = true) {
    if (format !== "raw" || !(key instanceof ArrayBuffer)) throw new TypeError("X-Wing keys are bytes");
    return keyFrom(isPublic ? "public" : "private", bytesOf(key));
  },
  async generateKeyPair() {
    const { secretKey, publicKey } = ml_kem768_x25519.keygen();
    return { publicKey: keyFrom("public", bytesOf(publicKey)), privateKey: keyFrom("private", bytesOf(secretKey)) };
  },
  async deriveKeyPair(): Promise<CryptoKeyPair> {
    throw new TypeError("Keys are always random here");
  },
  async encap({ recipientPublicKey, ekm }: { recipientPublicKey: CryptoKey; ekm?: unknown }) {
    // `ekm` is what would have been random, for the published examples.
    const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate((recipientPublicKey as RawKey).bytes, ekm instanceof ArrayBuffer ? new Uint8Array(ekm) : undefined);
    return { sharedSecret: whole(sharedSecret), enc: whole(cipherText) };
  },
  async decap({ recipientKey, enc }: { recipientKey: CryptoKey | CryptoKeyPair; enc: ArrayBufferLike | ArrayBufferView }) {
    const key = isPair(recipientKey) ? recipientKey.privateKey : recipientKey;
    return whole(ml_kem768_x25519.decapsulate(bytesOf(enc), (key as RawKey).bytes));
  },
};
export const XWing = xwing as unknown as KemInterface;

const suite = new CipherSuite({ kem: XWing, kdf: new HkdfSha256(), aead: new Aes256Gcm() });

export interface KeyPair { readonly publicKey: Bytes; readonly privateKey: CryptoKey }

export async function newKeyPair(): Promise<KeyPair> {
  const { publicKey, privateKey } = await XWing.generateKeyPair();
  return { publicKey: new Uint8Array(await XWing.serializePublicKey(publicKey)), privateKey };
}

/** Whether something can be locked for a public key: any bytes have the right length, but not all of them are a key. */
export function isUsable(publicKey: Bytes): boolean {
  try {
    ml_kem768_x25519.encapsulate(publicKey);
    return true;
  } catch {
    return false;
  }
}

/** Locks something for whoever has the private key. `about` has to be the same when it's opened. */
export async function lockFor(publicKey: Bytes, about: Bytes, content: Bytes): Promise<{ enc: Bytes; ct: Bytes }> {
  const recipientPublicKey = await XWing.deserializePublicKey(publicKey);
  const { enc, ct } = await suite.seal({ recipientPublicKey, info: about }, content);
  return { enc: new Uint8Array(enc), ct: new Uint8Array(ct) };
}

export async function unlock(privateKey: CryptoKey, about: Bytes, { enc, ct }: { enc: Bytes; ct: Bytes }): Promise<Bytes> {
  return new Uint8Array(await suite.open({ recipientKey: privateKey, enc, info: about }, ct));
}
