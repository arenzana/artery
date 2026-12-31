// Frames of sound and pictures, encrypted as SFrame has it (RFC 9605), with AES-256-GCM and SHA-512: its suite 5.
// No cryptographer has reviewed how this is used here.

const SUITE = 5;
const KEY_BYTES = 32;
const SALT_BYTES = 12;
const TAG_BYTES = 16;

/** Bytes that aren't shared with anyone else, as WebCrypto wants them. */
export type Bytes = Uint8Array<ArrayBuffer>;

/** Something that came in and can't be opened. `why` is counted, and never shown to whoever sent it. */
export class Refused extends Error {
  readonly why: string;
  constructor(why: string) {
    super(why);
    this.why = why;
  }
}

/** A number in as few bytes as it needs, and in one at least. */
function compact(value: bigint): number[] {
  const bytes: number[] = [];
  for (let rest = value; rest > 0n || bytes.length === 0; rest >>= 8n) bytes.unshift(Number(rest & 255n));
  return bytes;
}

const fixed = (value: bigint, size: number): number[] => Array.from({ length: size }, (_, i) => Number((value >> BigInt(8 * (size - 1 - i))) & 255n));
const read = (bytes: Uint8Array): bigint => bytes.reduce((sum, byte) => (sum << 8n) | BigInt(byte), 0n);

/** The start of an encrypted frame: which key it needs, and its number (RFC 9605, 4.3). */
export function encodeHeader(key: bigint, counter: bigint): Bytes {
  const part = (value: bigint): [number, number[]] => (value < 8n ? [Number(value), []] : [8 | (compact(value).length - 1), compact(value)]);
  const [keyBits, keyBytes] = part(key);
  const [counterBits, counterBytes] = part(counter);
  return Uint8Array.from([(keyBits << 4) | counterBits, ...keyBytes, ...counterBytes]);
}

export function decodeHeader(frame: Uint8Array): { key: bigint; counter: bigint; size: number } {
  const first = frame[0];
  if (first === undefined) throw new Refused("malformed");
  let at = 1;
  const part = (bits: number): bigint => {
    if (bits < 8) return BigInt(bits);
    const bytes = frame.subarray(at, (at += (bits & 7) + 1));
    if (at > frame.length) throw new Refused("malformed");
    return read(bytes);
  };
  const key = part(first >> 4);
  const counter = part(first & 15);
  return { key, counter, size: at };
}

/** The key and salt of a key number (RFC 9605, 4.4.2). Other numbers of the same base key give others. */
export async function deriveKey(base: Bytes, key: bigint): Promise<{ key: Bytes; salt: Bytes }> {
  const material = await crypto.subtle.importKey("raw", base, "HKDF", false, ["deriveBits"]);
  const derive = async (what: string, size: number): Promise<Bytes> => {
    const info = Uint8Array.from([...new TextEncoder().encode(`SFrame 1.0 Secret ${what} `), ...fixed(key, 8), ...fixed(BigInt(SUITE), 2)]);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-512", salt: new Uint8Array(0), info }, material, size * 8));
  };
  return { key: await derive("key", KEY_BYTES), salt: await derive("salt", SALT_BYTES) };
}

const join = (...parts: Uint8Array[]): Bytes => {
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
};

/** One key number's key, which either locks or opens. */
export class FrameKey {
  readonly number: bigint;
  readonly #key: CryptoKey;
  readonly #salt: Bytes;
  private constructor(number: bigint, key: CryptoKey, salt: Bytes) {
    this.number = number;
    this.#key = key;
    this.#salt = salt;
  }

  static async from(base: Bytes, number: bigint, use: "encrypt" | "decrypt"): Promise<FrameKey> {
    const { key, salt } = await deriveKey(base, number);
    return new FrameKey(number, await crypto.subtle.importKey("raw", key, "AES-GCM", false, [use]), salt);
  }

  #nonce(counter: bigint): Bytes {
    const bytes = fixed(counter, SALT_BYTES);
    return this.#salt.map((byte, i) => byte ^ (bytes[i] ?? 0));
  }

  /** Whoever calls this must never give the same counter twice. `Sealer` sees to that. */
  async lock(counter: bigint, metadata: Uint8Array, content: Bytes): Promise<Bytes> {
    const header = encodeHeader(this.number, counter);
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: this.#nonce(counter), additionalData: join(header, metadata), tagLength: TAG_BYTES * 8 }, this.#key, content);
    return join(header, new Uint8Array(sealed));
  }

  async open(metadata: Uint8Array, frame: Bytes): Promise<{ counter: bigint; content: Bytes }> {
    const { counter, size } = decodeHeader(frame);
    try {
      const content = await crypto.subtle.decrypt({ name: "AES-GCM", iv: this.#nonce(counter), additionalData: join(frame.subarray(0, size), metadata), tagLength: TAG_BYTES * 8 }, this.#key, frame.subarray(size));
      return { counter, content: new Uint8Array(content) };
    } catch {
      throw new Refused("changed");
    }
  }
}

/** How far behind the newest a frame may come, for those that overtake each other. */
const WINDOW = 1024n;

/** The numbers that have been opened, so that none is opened twice. */
export class Seen {
  #newest = -1n;
  #bits = 0n;
  has(counter: bigint): boolean {
    if (counter > this.#newest) return false;
    const age = this.#newest - counter;
    return age >= WINDOW || ((this.#bits >> age) & 1n) === 1n;
  }
  add(counter: bigint): void {
    if (counter > this.#newest) {
      const step = counter - this.#newest;
      this.#bits = step >= WINDOW ? 1n : ((this.#bits << step) | 1n) & ((1n << WINDOW) - 1n);
      this.#newest = counter;
    } else this.#bits |= 1n << (this.#newest - counter);
  }
}

/** Far more than a call can send, and far less than what AES-GCM can take with one key. */
export const MAX_COUNTER = 1n << 40n;

/** Locks frames with one key, each with a number of its own. */
export class Sealer {
  readonly #key: FrameKey;
  #next: bigint;
  constructor(key: FrameKey, first = 0n) {
    this.#key = key;
    this.#next = first;
  }
  async lock(metadata: Uint8Array, content: Bytes): Promise<Bytes> {
    // Taken before anything is waited for, so that two frames at once can't get the same.
    const counter = this.#next++;
    if (counter >= MAX_COUNTER) throw new Refused("worn-out");
    return this.#key.lock(counter, metadata, content);
  }
}

/** Opens frames with one key, each of them once. */
export class Opener {
  readonly #key: FrameKey;
  readonly #seen = new Seen();
  constructor(key: FrameKey) {
    this.#key = key;
  }
  async open(metadata: Uint8Array, frame: Bytes): Promise<Bytes> {
    if (this.#seen.has(decodeHeader(frame).counter)) throw new Refused("repeated");
    const { counter, content } = await this.#key.open(metadata, frame);
    // Only what's genuine counts as seen, and the same one may have been opened meanwhile.
    if (this.#seen.has(counter)) throw new Refused("repeated");
    this.#seen.add(counter);
    return content;
  }
}

/**
 * How much of a frame stays readable. Browsers read the start of a VP8 frame to cut it into packets and to find whole
 * pictures: whether it's one, its version, and its width and height (RFC 6386, 9.1). It's still protected from change.
 */
export function clearBytes(isPicture: boolean, frame: Uint8Array): number {
  if (!isPicture || frame.length === 0) return 0;
  return Math.min(frame.length, ((frame[0] ?? 0) & 1) === 0 ? 10 : 3);
}

export { join as concat };
