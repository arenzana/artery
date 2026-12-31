// Who's in a call and with which keys, and the keys that go between them. docs/encryption.md says how and why.
// No cryptographer has reviewed this.
import { type Bytes, FrameKey, Opener, Refused, Sealer, clearBytes, concat, decodeHeader } from "./frames.ts";
import { ENCAPSULATED_BYTES, type KeyPair, PUBLIC_BYTES, isUsable, lockFor, newKeyPair, unlock } from "./xwing.ts";

/** The call and the person that a pass is for. */
export interface Place { app: string; call: string; person: string }
/** What's sent, as part of the number of its key. A server that says it's something else is found out. */
export const KINDS = ["voice", "camera", "screen", "screen-sound"] as const;
export type Kind = (typeof KINDS)[number];
export interface Box { to: string; box: string }

/** How long the key before the newest still opens frames that were on their way. */
const KEEP_OLD = 10_000;
const ED25519_BYTES = 32;
const SIGNATURE_BYTES = 64;

export const toText = (bytes: Uint8Array): string => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export function fromText(text: string | undefined, size?: number): Bytes {
  if (text === undefined || !/^[A-Za-z0-9_-]*$/.test(text)) throw new Refused("malformed");
  try {
    const bytes = Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (letter) => letter.charCodeAt(0));
    if (size !== undefined && bytes.length !== size) throw new Refused("malformed");
    return bytes;
  } catch {
    throw new Refused("malformed");
  }
}

/** Joins things so that no other things give the same bytes: each comes after its length. */
function statement(what: string, ...parts: (string | Uint8Array | number)[]): Bytes {
  const encoder = new TextEncoder();
  const pieces = [`artery ${what} 1`, ...parts].map((part) => (part instanceof Uint8Array ? part : encoder.encode(String(part))));
  return concat(...pieces.flatMap((piece) => {
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, piece.length);
    return [length, piece];
  }));
}

const hash = async (bytes: Bytes): Promise<Bytes> => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
const publicKey = (bytes: Bytes): Promise<CryptoKey> => crypto.subtle.importKey("raw", bytes, "Ed25519", true, ["verify"]);

/** Somebody's public keys, once it's certain that they belong together and to this person in this call. */
interface Identity { readonly id: Bytes; readonly name: string; readonly verify: CryptoKey; readonly lock: Bytes }

async function identityOf(place: Place, sign: Bytes, lock: Bytes): Promise<Identity> {
  const id = await hash(statement("identity", place.app, place.call, place.person, sign, lock));
  return { id, name: toText(id), verify: await publicKey(sign), lock };
}

/** Whether an app's server vouched for keys, in a JWT that it signed with Ed25519 (RFC 8037). */
async function isVouched(jwt: string | undefined, place: Place, id: Bytes, vouchers: CryptoKey[], now: number): Promise<boolean> {
  const [head, body, signature, ...more] = (jwt ?? "").split(".");
  if (!head || !body || !signature || more.length > 0) return false;
  const signed = new TextEncoder().encode(`${head}.${body}`);
  try {
    const read = (text: string): Record<string, unknown> => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fromText(text))) as Record<string, unknown>;
    const header = read(head);
    const claims = read(body);
    if (header["alg"] !== "EdDSA" || "crit" in header) return false;
    if (claims["iss"] !== place.app || claims["call"] !== place.call || claims["sub"] !== place.person || claims["keys"] !== toText(id)) return false;
    if (typeof claims["exp"] !== "number" || claims["exp"] <= now) return false;
    const bytes = fromText(signature, SIGNATURE_BYTES);
    for (const voucher of vouchers) if (await crypto.subtle.verify("Ed25519", voucher, bytes, signed)) return true;
    return false;
  } catch {
    return false;
  }
}

/** The keys of another device: which numbers have come, and those that still open something. */
class Theirs {
  newest = 0;
  readonly bases = new Map<number, { base: Bytes; until: number; openers: Map<bigint, Promise<Opener>> }>();
}

/** One device's part in the encryption of a call: its own keys, everybody else's, and the frames. */
export class Keyring {
  readonly #place: Place;
  readonly #sign: CryptoKey;
  readonly #lock: KeyPair;
  readonly #me: Identity;
  readonly #proof: Bytes;
  readonly #vouchers: CryptoKey[] | undefined;
  readonly #others = new Map<string, Identity>();
  /** By identity and not by device, so that a server that gives somebody another device can't begin again with old keys. */
  readonly #theirs = new Map<string, Theirs>();
  #turn = 0;
  readonly #waiting = new Map<number, Map<Kind, Sealer>>();
  #sealers: Map<Kind, Sealer> | undefined;
  readonly #clock: () => number;

  private constructor(place: Place, sign: CryptoKey, lock: KeyPair, me: Identity, proof: Bytes, vouchers: CryptoKey[] | undefined, clock: () => number) {
    this.#place = place;
    this.#sign = sign;
    this.#lock = lock;
    this.#me = me;
    this.#proof = proof;
    this.#vouchers = vouchers;
    this.#clock = clock;
  }

  /** Makes new keys, for this call alone. With `vouchers`, only people whom one of them vouched for are let in. */
  static async make(place: Place, vouchers?: JsonWebKey[], clock: () => number = Date.now): Promise<Keyring> {
    const sign = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
    const lock = await newKeyPair();
    const me = await identityOf(place, new Uint8Array(await crypto.subtle.exportKey("raw", sign.publicKey)), lock.publicKey);
    const proof = new Uint8Array(await crypto.subtle.sign("Ed25519", sign.privateKey, statement("proof", me.id)));
    const trusted = vouchers && (await Promise.all(vouchers.map(({ kty, crv, x }) => crypto.subtle.importKey("jwk", { kty, crv, x } as JsonWebKey, "Ed25519", true, ["verify"]))));
    return new Keyring(place, sign.privateKey, lock, me, proof, trusted, clock);
  }

  /** What an app's server vouches for: a hash of the call, the person and their public keys. */
  get identity(): string {
    return this.#me.name;
  }

  /** The public keys, to go with the pass. */
  async announce(voucher = ""): Promise<string> {
    const sign = new Uint8Array(await crypto.subtle.exportKey("raw", this.#me.verify));
    return ["1", toText(sign), toText(this.#me.lock), toText(this.#proof), voucher].join("~");
  }

  /** Takes somebody in, on one device, if their keys are what they should be. */
  async meet(device: string, person: string, keys: string | undefined): Promise<void> {
    const [version, sign, lock, proof, voucher, ...more] = (keys ?? "").split("~");
    if (version !== "1" || more.length > 0) throw new Refused("malformed");
    const place = { ...this.#place, person };
    const them = await identityOf(place, fromText(sign, ED25519_BYTES), fromText(lock, PUBLIC_BYTES)).catch(() => {
      throw new Refused("malformed");
    });
    if (!(await crypto.subtle.verify("Ed25519", them.verify, fromText(proof, SIGNATURE_BYTES), statement("proof", them.id)))) throw new Refused("unproven");
    if (this.#vouchers && !(await isVouched(voucher, place, them.id, this.#vouchers, this.#clock() / 1000))) throw new Refused("unvouched");
    const known = this.#others.get(device);
    if (known?.name === them.name) return;
    // One device can't become another, and nobody's keys can be in two places, our own included.
    if (known || them.name === this.#me.name || [...this.#others.values()].some((other) => other.name === them.name)) throw new Refused("repeated");
    // Found out here, it's their problem alone. Later, nobody would get a new key.
    if (!isUsable(them.lock)) throw new Refused("malformed");
    this.#others.set(device, them);
  }

  /** Lets somebody go. What they send from now on isn't opened. */
  forget(device: string): void {
    const gone = this.#others.get(device);
    this.#others.delete(device);
    if (gone) this.#theirs.get(gone.name)?.bases.clear();
  }

  get devices(): string[] {
    return [...this.#others.keys()];
  }

  /** The same sixty digits for everybody who has the same keys for everybody. */
  async safetyCode(): Promise<string> {
    const names = [this.#me, ...this.#others.values()].map((it) => it.name).sort();
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-512", statement("safety code", ...names)));
    return Array.from({ length: 12 }, (_, i) => {
      const five = bytes.subarray(i * 5, i * 5 + 5).reduce((sum, byte) => sum * 256 + byte, 0);
      return String(five % 100_000).padStart(5, "0");
    }).join(" ");
  }

  /** A new key for what this device sends, locked for each of the others. It's used from `use` on. */
  async turn(): Promise<{ number: number; boxes: Box[] }> {
    const number = ++this.#turn;
    const base = crypto.getRandomValues(new Uint8Array(32));
    const sealers = new Map<Kind, Sealer>();
    for (const [i, kind] of KINDS.entries()) sealers.set(kind, new Sealer(await FrameKey.from(base, keyNumber(number, i), "encrypt")));
    const boxes: Box[] = [];
    for (const [to, them] of [...this.#others]) {
      const { enc, ct } = await lockFor(them.lock, statement("key", this.#me.id, them.id, number), base);
      const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", this.#sign, statement("box", this.#me.id, them.id, number, enc, ct)));
      boxes.push({ to, box: [enc, ct, signature].map(toText).join("~") });
      // Frames wait on the same thread, so they get a turn between one box and the next.
      await new Promise((done) => setTimeout(done));
    }
    base.fill(0);
    this.#waiting.set(number, sealers);
    return { number, boxes };
  }

  /** Locks everything with this key from now on, and forgets those before it. */
  use(number: number): void {
    const sealers = this.#waiting.get(number);
    if (!sealers) return;
    this.#sealers = sealers;
    for (const older of [...this.#waiting.keys()]) if (older <= number) this.#waiting.delete(older);
  }

  /** Takes a key that another device locked for this one. False when it's no news. */
  async receive(device: string, number: number, box: string): Promise<boolean> {
    const them = this.#others.get(device);
    if (!them) throw new Refused("unknown");
    if (!Number.isSafeInteger(number) || number < 1 || number > 2 ** 40) throw new Refused("malformed");
    const theirs = this.#theirs.get(them.name) ?? new Theirs();
    this.#theirs.set(them.name, theirs);
    if (number <= theirs.newest) return false;
    const [enc, ct, signature, ...more] = box.split("~");
    if (more.length > 0) throw new Refused("malformed");
    const sealed = { enc: fromText(enc, ENCAPSULATED_BYTES), ct: fromText(ct, 48) };
    if (!(await crypto.subtle.verify("Ed25519", them.verify, fromText(signature, SIGNATURE_BYTES), statement("box", them.id, this.#me.id, number, sealed.enc, sealed.ct)))) throw new Refused("changed");
    const base = await unlock(this.#lock.privateKey, statement("key", them.id, this.#me.id, number), sealed).catch(() => {
      throw new Refused("changed");
    });
    // Somebody may have left, or a newer key come, while this one was opened.
    if (number <= theirs.newest || this.#others.get(device) !== them) return false;
    theirs.newest = number;
    for (const old of theirs.bases.values()) old.until = Math.min(old.until, this.#clock() + KEEP_OLD);
    theirs.bases.set(number, { base, until: Infinity, openers: new Map() });
    this.tidy();
    return true;
  }

  /** Forgets the keys whose time is over. */
  tidy(): void {
    for (const theirs of this.#theirs.values()) for (const [number, old] of [...theirs.bases]) if (old.until <= this.#clock()) theirs.bases.delete(number);
  }

  /** Encrypts a frame of ours. Without a key there's nothing to send. */
  async lock(kind: Kind, frame: Bytes): Promise<Bytes> {
    const sealer = this.#sealers?.get(kind);
    if (!sealer) throw new Refused("no-key");
    const clear = clearBytes(isPicture(kind), frame);
    const start = frame.slice(0, clear);
    return concat(start, await sealer.lock(start, frame.slice(clear)));
  }

  /** Opens a frame that's said to be from this device and of this kind. */
  async open(device: string, kind: Kind, frame: Bytes): Promise<Bytes> {
    this.tidy();
    const clear = clearBytes(isPicture(kind), frame);
    const start = frame.slice(0, clear);
    const sealed = frame.slice(clear);
    const { key } = decodeHeader(sealed);
    if (Number(key & 3n) !== KINDS.indexOf(kind)) throw new Refused("other-kind");
    const them = this.#others.get(device);
    const found = them && this.#theirs.get(them.name)?.bases.get(Number(key >> 2n));
    if (!found) throw new Refused("no-key");
    let opener = found.openers.get(key);
    if (!opener) {
      opener = FrameKey.from(found.base, key, "decrypt").then((made) => new Opener(made));
      found.openers.set(key, opener);
    }
    return concat(start, await (await opener).open(start, sealed));
  }
}

const isPicture = (kind: Kind): boolean => kind === "camera" || kind === "screen";
/** Each kind has its own key and its own numbers, so none is ever used twice. */
const keyNumber = (turn: number, kind: number): bigint => (BigInt(turn) << 2n) | BigInt(kind);
