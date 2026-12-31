// The worker that every frame goes through, on its way out and in. It alone has the keys that open a call.
import { type Bytes, Refused } from "./frames.ts";
import { type Kind, Keyring, type Place } from "./keys.ts";

/** What the page asks for. Each has an answer with the same number, and `broken` comes by itself. */
export type Ask =
  | { do: "make"; place: Place; vouchers?: JsonWebKey[] }
  | { do: "announce"; voucher?: string }
  | { do: "meet"; device: string; person: string; keys: string | undefined }
  | { do: "forget"; device: string }
  | { do: "keep"; devices: string[] }
  | { do: "turn" }
  | { do: "use"; number: number; within: number }
  | { do: "receive"; device: string; number: number; box: string }
  | { do: "code" }
  | { do: "counts" };
/** What a transform is told: what it sends, or the number of the seat that it receives, and over which connection. */
export type Way = { peer: number } & ({ way: "out"; kind: Kind } | { way: "in"; seat: number });
/** Who's in a seat, or that it's gone for good. It has no answer, since it only has to come before the frames do. */
export interface Seated { seat: number; from: { device: string; kind: Kind } | undefined; isGone?: boolean }

interface Transformer { options: Way; readable: ReadableStream<Frame>; writable: WritableStream<Frame>; sendKeyFrameRequest?: () => Promise<unknown> }
interface Frame { data: ArrayBuffer }
interface Scope {
  onrtctransform: ((event: { transformer: Transformer }) => void) | null;
  onmessage: ((event: MessageEvent<{ id: number; ask: Ask } | Seated>) => void) | null;
  postMessage(message: unknown): void;
}
const scope = self as unknown as Scope;

let ring: Keyring | undefined;
const seats = new Map<number, Seated["from"]>();
const pictures = new Map<number, Transformer>();
/** The seats whose pictures came before their key, so that a whole one has to be asked for once it's there. */
const isWaiting = new Set<number>();
const counts: Record<string, number> = { locked: 0, opened: 0 };
const count = (what: string): void => {
  counts[what] = (counts[what] ?? 0) + 1;
};

const made = (): Keyring => {
  if (!ring) throw new Refused("no-key");
  return ring;
};

async function answer(ask: Ask): Promise<unknown> {
  switch (ask.do) {
    case "make":
      ring = await Keyring.make(ask.place, ask.vouchers);
      return ring.identity;
    case "announce":
      return made().announce(ask.voucher);
    case "meet":
      return made().meet(ask.device, ask.person, ask.keys);
    case "forget":
      return made().forget(ask.device);
    case "keep": {
      const here = new Set(ask.devices);
      for (const device of made().devices) if (!here.has(device)) made().forget(device);
      return;
    }
    case "turn":
      return made().turn();
    // Timed here, since a page that's hidden has its timers slowed. Whichever time comes first counts, and an older key never
    // follows a newer one.
    case "use":
      return void setTimeout(() => ring?.use(ask.number), ask.within);
    case "receive": {
      const isNew = await made().receive(ask.device, ask.number, ask.box);
      for (const seat of [...isWaiting]) if (isNew && seats.get(seat)?.device === ask.device) {
        isWaiting.delete(seat);
        void pictures.get(seat)?.sendKeyFrameRequest?.().catch(() => undefined);
      }
      return isNew;
    }
    case "code":
      return made().safetyCode();
    case "counts":
      return { ...counts, seats: seats.size, pictures: pictures.size };
  }
}

// One after another, as each may change what the next finds.
let last: Promise<unknown> = Promise.resolve();
scope.onmessage = ({ data }) => {
  if (typeof data !== "object") return;
  if ("seat" in data) {
    isWaiting.delete(data.seat);
    if (data.from) seats.set(data.seat, data.from);
    else seats.delete(data.seat);
    if (data.isGone) pictures.delete(data.seat);
    return;
  }
  const { id, ask } = data;
  last = last.then(() => answer(ask)).then(
    (result) => scope.postMessage({ id, result }),
    (error: unknown) => scope.postMessage({ id, why: error instanceof Refused ? error.why : "failed", message: String(error) }),
  );
};

/** A frame that can't be locked isn't sent, and one that can't be opened isn't played. Nothing goes through as it was. */
async function pass(way: Way, frame: Frame, on: TransformStreamDefaultController<Frame>): Promise<void> {
  // Chromium makes some of its own that have nothing in them.
  if (frame.data.byteLength === 0) return;
  try {
    if (way.way === "out") {
      frame.data = (await made().lock(way.kind, new Uint8Array(frame.data))).buffer;
      count("locked");
    } else {
      const from = seats.get(way.seat);
      if (!from) throw new Refused("no-seat");
      frame.data = (await made().open(from.device, from.kind, new Uint8Array(frame.data) as Bytes)).buffer;
      count("opened");
    }
  } catch (error) {
    const why = error instanceof Refused ? error.why : "failed";
    count(why);
    if (way.way === "in" && why === "no-key") isWaiting.add(way.seat);
    return;
  }
  on.enqueue(frame);
}

scope.onrtctransform = ({ transformer }) => {
  const { options, readable, writable } = transformer;
  if (options.way === "in") pictures.set(options.seat, transformer);
  void readable.pipeThrough(new TransformStream<Frame, Frame>({ transform: (frame, on) => pass(options, frame, on) })).pipeTo(writable).catch((error: unknown) => {
    // The page knows whether the connection was closed, which ends this as well, or whether nothing gets through any more.
    scope.postMessage({ broken: options.peer, message: String(error) });
  });
};

setInterval(() => ring?.tidy(), 5000);
scope.postMessage({ id: 0 });
