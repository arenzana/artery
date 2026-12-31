// The page's side of the encryption: starts the worker, asks it things, and leads every frame through it.
import type { Box, Kind, Place } from "./keys.ts";
import type { Ask, Seated, Way } from "./worker.ts";

/** The worker's code, which the build puts here, so that `artery.js` stays one file. */
declare const ARTERY_WORKER: string;
const START_WITHIN = 10_000;
/** How long it may take over an answer. The longest are the keys of a full call, on a slow phone. */
const ANSWER_WITHIN = 20_000;

/** Why something couldn't be done. `why` is one of the worker's words. */
export class Unsealed extends Error {
  constructor(readonly why: string, message: string) {
    super(message);
  }
}

export class Sealing {
  readonly #waiting = new Map<number, { done: (result: unknown) => void; fail: (error: Unsealed) => void; limit: ReturnType<typeof setTimeout> }>();
  #last = 0;
  /** What the app's server is asked to vouch for. */
  identity = "";
  /** Called when nothing can be locked or opened any more, over one connection or, without a number, over any. */
  onbroken: ((message: string, peer?: number) => void) | undefined;

  private constructor(private readonly worker: Worker) {
    worker.onmessage = ({ data }: MessageEvent<{ id: number; result?: unknown; why?: string; message?: string } | { broken: number; message: string }>) => {
      if ("broken" in data) return this.onbroken?.(data.message, data.broken);
      const asked = this.#waiting.get(data.id);
      this.#waiting.delete(data.id);
      clearTimeout(asked?.limit);
      if (data.why === undefined) asked?.done(data.result);
      else asked?.fail(new Unsealed(data.why, data.message ?? data.why));
    };
    worker.onerror = (event) => this.#break(event.message || "the worker failed");
    worker.onmessageerror = () => this.#break("a message of the worker can't be read");
  }

  #break(message: string): void {
    this.#failAll(new Unsealed("failed", message));
    this.onbroken?.(message);
  }

  #failAll(error: Unsealed): void {
    for (const { fail, limit } of this.#waiting.values()) {
      clearTimeout(limit);
      fail(error);
    }
    this.#waiting.clear();
  }

  /** Fails with what's missing in this browser, and never goes on without it. */
  static async start(place: Place, vouchers: JsonWebKey[] | undefined): Promise<Sealing> {
    if (!isSecureContext) throw new Unsealed("unsupported", "it works only over HTTPS or on localhost");
    if (typeof RTCRtpScriptTransform !== "function") throw new Unsealed("unsupported", "it has no RTCRtpScriptTransform");
    const address = URL.createObjectURL(new Blob([ARTERY_WORKER], { type: "text/javascript" }));
    let worker: Worker | undefined;
    try {
      const begun = (worker = new Worker(address, { name: "artery" }));
      await new Promise<void>((done, fail) => {
        const limit = setTimeout(() => fail(new Error("the worker didn't start")), START_WITHIN);
        begun.onmessage = () => { clearTimeout(limit); done(); };
        begun.onerror = (event) => { clearTimeout(limit); fail(new Error(event.message || "the page's security policy may not allow workers from `blob:`")); };
      });
      const sealing = new Sealing(begun);
      sealing.identity = (await sealing.ask({ do: "make", place, ...(vouchers && { vouchers }) })) as string;
      return sealing;
    } catch (error) {
      worker?.terminate();
      throw new Unsealed("unsupported", error instanceof Error ? error.message : String(error));
    } finally {
      URL.revokeObjectURL(address);
    }
  }

  ask(ask: Ask): Promise<unknown> {
    return new Promise((done, fail) => {
      const id = ++this.#last;
      this.#waiting.set(id, { done, fail, limit: setTimeout(() => this.#break("the worker doesn't answer"), ANSWER_WITHIN) });
      this.worker.postMessage({ id, ask });
    });
  }

  async turn(): Promise<{ number: number; boxes: Box[] }> {
    return (await this.ask({ do: "turn" })) as { number: number; boxes: Box[] };
  }

  /** Everything that this sends is locked. It has to be called before anything is sent. */
  lock(sender: RTCRtpSender, kind: Kind, peer: number): void {
    sender.transform = new RTCRtpScriptTransform(this.worker, { way: "out", kind, peer } satisfies Way);
  }

  /** Everything that comes in here is opened, or not played. */
  open(receiver: RTCRtpReceiver, seat: number, peer: number): void {
    receiver.transform = new RTCRtpScriptTransform(this.worker, { way: "in", seat, peer } satisfies Way);
  }

  seated(seat: number, from: Seated["from"]): void {
    this.worker.postMessage({ seat, from } satisfies Seated);
  }

  /** A seat that's gone with its connection, and never comes back. */
  left(seat: number): void {
    this.worker.postMessage({ seat, from: undefined, isGone: true } satisfies Seated);
  }

  end(): void {
    this.onbroken = undefined;
    this.worker.terminate();
    this.#failAll(new Unsealed("ended", "The call has ended"));
  }
}
