/**
 * Artery in the browser: joins a call, sends your voice, camera and screen, and plays everyone else's.
 * What it says to the server is in docs/PROTOCOL.md.
 */
import { Sealing, Unsealed } from "./sealing.ts";
import type { Kind, Place } from "./keys.ts";

export type { Kind };
export type Right = "hear" | "voice" | "camera" | "screen";
/** How large a picture to receive: "none" stops it, and costs nothing. */
export type Size = "small" | "large" | "none";
export type State = "connecting" | "connected" | "reconnecting" | "ended";

export interface JoinOptions {
  /** Gets a new pass from your server, for coming back after a long time away. It throws if they may not come back. */
  renew?: () => Promise<string>;
  /**
   * "end-to-end" unless you say otherwise: only the people in the call can open what's sent. **No cryptographer has reviewed
   * it.** With "transport", Artery can hear and see the call. Everyone in a call has to have the same.
   */
  encryption?: "end-to-end" | "transport";
  /** Lets in only those whose keys your server vouched for, so that Artery can't put its own in their place. */
  vouch?: Vouch;
  /** Where Artery is, when this file comes from somewhere else. */
  server?: string;
}

/** How your server vouches for people's keys. docs/encryption.md has the token. */
export interface Vouch {
  /** Your server's public Ed25519 keys, as JWKs. They have to come with your page, and never from Artery. */
  keys: JsonWebKey[];
  /** Asks your server to sign for `identity`, which stands for this browser's keys in this call. Gives back the token. */
  ask: (identity: string) => Promise<string>;
}

/** Somebody whose keys can't be trusted, and why: `unvouched`, `unproven`, `malformed` or `repeated`. */
export interface Refusal { id: string; name: string | undefined; reason: string }

/** Something that went wrong, with a `code` that never changes. */
export class ArteryError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "ArteryError";
  }
}

/** One thing that somebody else sends. */
export interface Track {
  readonly id: string;
  readonly kind: Kind;
  readonly person: Person;
  readonly muted: boolean;
  /** Plays it. Sound plays by itself; put a picture's in your page. */
  readonly element: HTMLMediaElement;
}

/** Somebody else in the call, on as many devices as they like. */
export interface Person {
  readonly id: string;
  readonly name: string | undefined;
  readonly data: unknown;
  readonly tracks: readonly Track[];
  readonly speaking: boolean;
}

export interface CallEvents {
  join: { person: Person };
  leave: { person: Person };
  track: { person: Person; track: Track; element: HTMLMediaElement };
  untrack: { person: Person; track: Track; element: HTMLMediaElement };
  mute: { person: Person; track: Track; muted: boolean };
  can: { can: readonly Right[] };
  speaking: { person: Person; speaking: boolean };
  state: { state: State };
  /** Somebody came whose keys can't be trusted. `call.refused` also has those who were here before you. */
  refused: Refusal;
  /** The safety code is another one, since somebody came or left. */
  "safety-code": { safetyCode: string };
  /** The browser won't play sound until somebody presses something. Call `call.play()` when they do. */
  silent: Record<string, never>;
  end: { code: string; message: string };
}

interface SeenTrack { id: string; kind: Kind; muted: boolean }
interface Seen { device: string; id: string; name?: string; data?: unknown; keys?: string; tracks: SeenTrack[] }
type FromServer =
  | { type: "joined"; device: string; resume: string; can: Right[]; most: number; people: Seen[] }
  | { type: "answer"; id: number; sdp: string; tracks: Partial<Record<Kind, string>>; refused: Kind[] }
  | { type: "join"; person: Seen }
  | { type: "leave"; device: string }
  | { type: "track"; device: string; track: SeenTrack }
  | { type: "untrack"; device: string; track: string }
  | { type: "mute"; device: string; track: string; muted: boolean }
  | { type: "can"; can: Right[] }
  | { type: "restart" }
  | { type: "key"; device: string; number: number; box: string }
  | { type: "keys-sent"; number: number }
  | { type: "error"; code: string; error: string }
  | { type: "pong" };

/** How often the connection is tried, and how long it may be silent before it's taken for dead, in milliseconds. */
const PING_EVERY = 3000;
const SILENT_FOR = 7000;
const CONNECT_WITHIN = 8000;
/** How long media may take to connect before another path is looked for. */
const MEDIA_WITHIN = 6000;
/** How long the server may take to pass a new key on, and how long it then travels, before it's used. */
const KEYS_WITHIN = 2000;
const KEYS_TRAVEL = 100;
/** How far new keys are apart at least, so that people who come and go quickly don't make us send more than we may. */
const KEYS_APART = 100;
const RETRY_AFTER = [0, 300, 700, 1500, 3000];
/** How long to go on trying when nothing answers. */
const GIVE_UP_AFTER = 120_000;
/** How loud a voice has to be to count, from 0 to 1, and how long a pause still counts as speaking. */
const LOUD = 0.015;
const HUSH = 500;

/** Refusals that another try with the same pass can't change, but a new pass might. */
/** Refusals that may be over in a moment, so that somebody who was in the call keeps trying. */
const PASSING = new Set(["unreachable", "failed", "too-fast", "busy", "too-many-connections"]);
const STALE = new Set(["gone", "pass-expired", "removed"]);

/** Up to this many of the screen's own pixels across, the small size of a picture is enough. */
const SMALL_ENOUGH = 480;
/** How many things can arrive at once: Firefox takes 128 in one connection, and four of those are for what we send. */
const PLACES = 124;
/**
 * How many of each kind, in a call that this many others can be in. There's a place for every voice, even one that comes last,
 * and the rest share what's left. Up to 31 others, that's everything they can send.
 */
const mostOf = (others: number): Record<Kind, number> => {
  const left = PLACES - others;
  if (left >= 3 * others) return { voice: others, camera: others, screen: others, "screen-sound": others };
  const screens = Math.floor(left / 6);
  return { voice: others, camera: left - 2 * screens, screen: screens, "screen-sound": screens };
};
/** Artery learns where we are from what arrives. Firefox repeats every address of the machine in every part of an offer. */
const OWN_ADDRESSES = /^a=(candidate:.*|end-of-candidates)\r\n/gm;
/** What Artery passes on, and `rtx`, which is how a picture's lost packets come again. */
const CODECS = new Set(["audio/opus", "video/vp8", "video/rtx"]);

/** The two sizes that a picture is sent in. Artery gives each viewer the one they need. */
const SIZES: Partial<Record<Kind, RTCRtpEncodingParameters[]>> = {
  camera: [
    { rid: "s", scaleResolutionDownBy: 4, maxBitrate: 150_000 },
    { rid: "l", scaleResolutionDownBy: 1, maxBitrate: 1_500_000 },
  ],
  screen: [
    { rid: "s", scaleResolutionDownBy: 2, maxBitrate: 300_000, maxFramerate: 5 },
    { rid: "l", scaleResolutionDownBy: 1, maxBitrate: 2_500_000 },
  ],
};

/** The size that an element needs. One that isn't in the page may be drawn from there, so it gets the small one. */
function sizeFor(element: HTMLMediaElement): Size {
  if (!element.isConnected) return "small";
  const width = element.getBoundingClientRect().width * devicePixelRatio;
  return width === 0 ? "none" : width <= SMALL_ENOUGH ? "small" : "large";
}

const isSound = (kind: Kind): boolean => kind === "voice" || kind === "screen-sound";
const rightFor = (kind: Kind): Right => (kind === "screen-sound" ? "screen" : kind);
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

class RemoteTrack implements Track {
  readonly element: HTMLMediaElement;
  muted: boolean;
  seat: Seat | undefined;
  isAnnounced = false;
  /** What the page asked for, and what the server was told. */
  chosen: Size | undefined;
  told: Size | undefined;
  constructor(readonly id: string, readonly kind: Kind, readonly person: RemotePerson, readonly device: string, muted: boolean) {
    this.muted = muted;
    this.element = document.createElement(isSound(kind) ? "audio" : "video");
    this.element.autoplay = true;
    if (this.element instanceof HTMLVideoElement) {
      this.element.playsInline = true;
      this.element.muted = true;
    }
  }
}

class RemotePerson implements Person {
  name: string | undefined;
  data: unknown;
  speaking = false;
  heardAt = 0;
  readonly devices = new Set<string>();
  readonly all: RemoteTrack[] = [];
  constructor(readonly id: string) {}
  get tracks(): readonly Track[] {
    return this.all.filter((track) => track.isAnnounced);
  }
}

/** The size to ask for of a track. */
const sizeOf = (track: RemoteTrack): Size => (isSound(track.kind) ? "large" : (track.chosen ?? sizeFor(track.element)));

/** A section of the connection that receives. It's used again when what it carried ends. */
interface Seat { readonly number: number; transceiver: RTCRtpTransceiver; track: RemoteTrack | undefined }

/** Your own voice, camera or screen. */
export class Source {
  #track: MediaStreamTrack | undefined;
  #isOurs = false;
  #muted = false;
  /** Goes up with each `on` and `off`, so that one that waited for the browser knows whether it still counts. */
  #turn = 0;
  /** What `mute` said while the browser was asking. */
  #mutedMeanwhile: boolean | undefined;
  constructor(readonly kind: Kind, private readonly call: Call) {}

  /** What's being sent, or nothing. */
  get track(): MediaStreamTrack | undefined {
    return this.#track;
  }
  get muted(): boolean {
    return this.#muted;
  }

  /**
   * Starts sending. Asks the browser for the microphone, the camera or the screen, unless you give a `track` of your own.
   * Anything else in `options` is passed to the browser, such as `deviceId`. It fails with `cancelled` if `off()`, another
   * `on()` or a change of rights came first, and with `ended` if the call did: what the browser gives after that is let go.
   */
  async on(options: MediaTrackConstraints & { track?: MediaStreamTrack; muted?: boolean } = {}): Promise<void> {
    this.#check();
    const turn = ++this.#turn;
    this.#mutedMeanwhile = undefined;
    const { track, muted, ...constraints } = options;
    const [found, sound] = track ? [track, undefined] : await this.#ask(constraints);
    if (!found || turn !== this.#turn) {
      // Somebody may take a minute to answer the browser, and have changed their mind.
      if (!track) for (const it of [found, sound]) it?.stop();
      throw found ? this.#whyNot() : new ArteryError("nothing-found", `The browser gave nothing to send as ${this.kind}`);
    }
    this._take(found, !track, this.#mutedMeanwhile ?? muted ?? false);
    // Whatever sound the last share had ends with it, also when this one has none.
    if (this.kind === "screen") this.call._screenSound._take(sound, true, this.#muted);
    try {
      await this.call._changed();
    } catch (error) {
      if (turn === this.#turn) this._end();
      throw error;
    }
    if (turn !== this.#turn) throw this.#whyNot();
    if (this.call._refused.has(this.kind)) {
      this._end();
      throw this.#notAllowed();
    }
  }

  #check(): void {
    if (this.call.state === "ended") throw new ArteryError("ended", "The call is over");
    if (!this.call.can.includes(rightFor(this.kind))) throw this.#notAllowed();
  }

  #notAllowed(): ArteryError {
    return new ArteryError("not-allowed", `The pass doesn't let you send your ${this.kind}`);
  }

  /** Why something that was started didn't go on. */
  #whyNot(): ArteryError {
    try {
      this.#check();
    } catch (error) {
      return error as ArteryError;
    }
    return new ArteryError("cancelled", `Your ${this.kind} was turned off, or on again, before this was done`);
  }

  async #ask(constraints: MediaTrackConstraints): Promise<[MediaStreamTrack | undefined, MediaStreamTrack | undefined]> {
    if (this.kind === "voice") return [(await navigator.mediaDevices.getUserMedia({ audio: constraints })).getAudioTracks()[0], undefined];
    if (this.kind === "camera") {
      const video = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, ...constraints };
      return [(await navigator.mediaDevices.getUserMedia({ video })).getVideoTracks()[0], undefined];
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: constraints, audio: true });
    return [stream.getVideoTracks()[0], stream.getAudioTracks()[0]];
  }

  /** Stops sending, and lets go of the device, also if the browser is still asking for it. */
  async off(): Promise<void> {
    const wasOn = this.#track !== undefined;
    this._end();
    if (wasOn) await this.call._changed();
  }

  /** Silences it, or brings it back, at once and without asking the browser again. A screen's sound goes with it. */
  mute(muted = true): void {
    this.#mutedMeanwhile = muted;
    if (this.kind === "screen") this.call._screenSound.mute(muted);
    if (this.#muted === muted) return;
    this.#muted = muted;
    if (this.#track) this.#track.enabled = !muted;
    this.call._mute(this.kind, muted);
  }

  /** @internal Has this instead of what it had, or nothing. `isOurs` when the browser gave it to us, so that we let go of it. */
  _take(track: MediaStreamTrack | undefined, isOurs: boolean, muted: boolean): void {
    if (this.#isOurs && this.#track !== track) this.#track?.stop();
    this.#track = track;
    this.#isOurs = isOurs;
    this.#muted = muted;
    if (!track) return;
    track.enabled = !muted;
    // The browser's own button to stop sharing, or a microphone that was unplugged.
    track.addEventListener("ended", () => {
      if (this.#track === track) void this.off();
    });
  }

  /** @internal Lets go of everything, and of what's still being asked for, without telling anyone. */
  _end(): void {
    this.#turn++;
    this._take(undefined, false, this.#muted);
    if (this.kind === "screen") this.call._screenSound._end();
  }
}

/** A call you're in. */
export class Call extends EventTarget {
  readonly voice = new Source("voice", this);
  readonly camera = new Source("camera", this);
  readonly screen = new Source("screen", this);
  /** @internal */
  readonly _screenSound = new Source("screen-sound", this);
  /** @internal The kinds that the server wouldn't take. */
  readonly _refused = new Set<Kind>();

  #state: State = "connecting";
  /** What happened before the page could listen, in order. */
  #held: Event[] | undefined = [];
  #can: Right[] = [];
  readonly #people = new Map<string, RemotePerson>();
  #me = "";
  #resume = "";
  #socket: WebSocket | undefined;
  #heardAt = 0;
  #peer: RTCPeerConnection | undefined;
  #seats: Seat[] = [];
  readonly #senders = new Map<Kind, RTCRtpTransceiver>();
  #sent: Partial<Record<Kind, string>> = {};
  #offers = 0;
  #answers = new Map<number, (answer: Extract<FromServer, { type: "answer" }> | undefined) => void>();
  /** The exchange that's going on, and whether another is needed after it. */
  #exchange: Promise<void> | undefined;
  #isStale = false;
  #restarts = false;
  /** Since when the connection for media has been on its way, or nothing when it's there. */
  #tryingSince: number | undefined;
  #isReconnecting = false;
  readonly #timers: ReturnType<typeof setInterval>[] = [];
  readonly #address: string;
  #ending: ArteryError | undefined;
  /** The encryption between people, or nothing when the app went without it. */
  #sealing: Sealing | undefined;
  #safetyCode: string | undefined;
  readonly #refused = new Map<string, Refusal>();
  /** Messages wait here for their turn, since looking at keys takes a moment. */
  #inbox: Promise<void> = Promise.resolve();
  #turning: Promise<void> | undefined;
  #isKeyOld = false;
  #lastSeat = 0;
  #most = mostOf(0);
  /** How many connections for media there have been, which is the number of this one. */
  #peers = 0;

  /** @internal Use `join`. */
  constructor(private pass: string, private readonly options: JoinOptions) {
    super();
    const base = new URL(options.server ?? new URL(import.meta.url).origin);
    base.protocol = base.protocol === "http:" || base.protocol === "ws:" ? "ws:" : "wss:";
    base.pathname = `${base.pathname.replace(/\/$/, "")}/v1/join`;
    this.#address = base.href;
  }

  get state(): State {
    return this.#state;
  }
  /** What your pass lets you do, which your server can change during the call. */
  get can(): readonly Right[] {
    return this.#can;
  }
  /**
   * Sixty digits that are the same for everybody, if nobody is in between. Two people who read out the same ones can be
   * sure of it. They change whenever somebody comes or leaves. Nothing with `encryption: "transport"`.
   */
  get safetyCode(): string | undefined {
    return this.#safetyCode;
  }
  /** Those here whose keys can't be trusted. They aren't among `people`, aren't played, and get no keys. */
  get refused(): Refusal[] {
    return [...this.#refused.values()];
  }
  /** Everyone else who's here. */
  get people(): readonly Person[] {
    return [...this.#people.values()];
  }

  override addEventListener<K extends keyof CallEvents>(type: K, listener: (event: CustomEvent<CallEvents[K]>) => void, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, listener: unknown, options?: boolean | AddEventListenerOptions): void {
    super.addEventListener(type, listener as EventListener, options);
  }

  #emit<K extends keyof CallEvents>(type: K, detail: CallEvents[K]): void {
    const event = new CustomEvent(type, { detail });
    if (this.#held) this.#held.push(event);
    else this.dispatchEvent(event);
  }

  #become(state: State): void {
    if (this.#state === state || this.#state === "ended") return;
    this.#state = state;
    this.#emit("state", { state });
  }

  /** Leaves, and lets go of the microphone, the camera and the screen. */
  leave(): void {
    this.#finish("left", "You left the call");
  }

  /**
   * The size of somebody's pictures to receive. Without it, the size of each element in the page decides, and one that's
   * hidden gets nothing.
   */
  quality(person: Person, size: Size | undefined): void {
    for (const track of this.#people.get(person.id)?.all ?? []) {
      track.chosen = size;
      this.#resize(track);
    }
  }

  /** Tells the server when a picture needs another size. */
  #resize(track: RemoteTrack): void {
    if (isSound(track.kind) || !track.seat || track.told === undefined) return;
    const size = sizeOf(track);
    if (track.told === size) return;
    track.told = size;
    this.#say({ type: "quality", track: track.id, size });
  }

  readonly #sizes = new ResizeObserver((entries) => {
    for (const { target } of entries) for (const person of this.#people.values()) for (const track of person.all) if (track.element === target) this.#resize(track);
  });

  /** Plays everyone's sound, after a `silent` event, when somebody has pressed something. */
  async play(): Promise<void> {
    const sounds = [...this.#people.values()].flatMap((person) => person.all).filter((track) => isSound(track.kind) && track.element.srcObject);
    await Promise.all(sounds.map((track) => track.element.play()));
  }

  /** @internal */
  async _start(): Promise<void> {
    try {
      if (this.options.encryption !== "transport") await this.#seal();
      await this.#connect(await this.#joining());
      this.#timers.push(setInterval(() => this.#watch(), 1000), setInterval(() => void this.#listen(), 200));
      addEventListener("pagehide", this.#onPageHide);
      addEventListener("online", this.#onOnline);
      await this._changed();
    } catch (error) {
      // Nobody gets a call that they could leave, so it's left here.
      const why = this.#ending ?? error;
      this.#finish("failed", String(error));
      throw why;
    }
  }

  /**
   * @internal Gives out what was held back, in a task of its own: whoever awaits `join`, at however many removes, goes on
   * before that and can add listeners. A timer would wait for up to a second in a page that's hidden.
   */
  _release(): void {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      // What happens in a listener comes after what had already happened.
      for (let event = this.#held?.shift(); event; event = this.#held?.shift()) this.dispatchEvent(event);
      this.#held = undefined;
    };
    port2.postMessage(undefined);
  }

  /** @internal Fails with what ended the call, if it ended before anyone could listen for that. */
  _check(): void {
    if (this.#ending) throw this.#ending;
  }

  /** Makes the keys for this call. Without them there's no call. */
  async #seal(): Promise<void> {
    const { iss, call, sub } = this.#claims();
    if (!iss || !call || !sub) throw new ArteryError("pass-malformed", "The pass can't be read");
    const place: Place = { app: iss, call, person: sub };
    this.#sealing = await Sealing.start(place, this.options.vouch?.keys).catch((error: unknown) => {
      throw new ArteryError("encryption-unsupported", `This browser can't encrypt the call end to end: ${error instanceof Error ? error.message : String(error)}`);
    });
    // Nobody would hear anything any more, and nothing would say so. A connection that was closed ends its own part, too.
    this.#sealing.onbroken = (message, peer) => {
      if (peer !== undefined && (peer !== this.#peers || !this.#peer || this.#peer.connectionState === "closed")) return;
      this.#finish("encryption-failed", `The encryption stopped working: ${message}`);
    };
  }

  /** The first message, with our public keys, and what your server says of them. */
  async #joining(): Promise<{ type: "join"; pass: string; keys?: string }> {
    if (!this.#sealing) return { type: "join", pass: this.pass };
    const voucher = await this.options.vouch?.ask(this.#sealing.identity);
    return { type: "join", pass: this.pass, keys: (await this.#sealing.ask({ do: "announce", ...(voucher && { voucher }) })) as string };
  }

  readonly #onPageHide = (): void => this.leave();
  readonly #onOnline = (): void => this.#lost();

  /** Opens the WebSocket, says the first thing, and waits until it's been let in. */
  #connect(first: { type: "join"; pass: string; keys?: string } | { type: "resume"; token: string }): Promise<void> {
    return new Promise((done, fail) => {
      // Whatever came before this may have taken a while, and the call been left meanwhile.
      if (this.#isOver()) return fail(this.#ending);
      const socket = new WebSocket(this.#address);
      this.#socket = socket;
      let isIn = false;
      const giveUp = (error: ArteryError): void => {
        clearTimeout(limit);
        if (this.#socket === socket) this.#socket = undefined;
        socket.close();
        fail(error);
      };
      const limit = setTimeout(() => giveUp(new ArteryError("unreachable", "Artery didn't answer")), CONNECT_WITHIN);
      socket.onopen = () => socket.send(JSON.stringify(first));
      socket.onmessage = ({ data }) => {
        if (this.#socket !== socket) return;
        this.#heardAt = performance.now();
        const message = JSON.parse(data as string) as FromServer;
        const sealing = this.#sealing;
        if (!sealing) return take(message);
        this.#inbox = this.#inbox.then(async () => {
          const vetted = this.#socket === socket ? await this.#vet(message, sealing, () => this.#socket === socket) : undefined;
          if (vetted && this.#socket === socket) take(vetted);
        }).catch((error: unknown) => {
          if (this.#state !== "ended") this.#finish("encryption-failed", `The keys couldn't be looked at: ${String(error)}`);
        });
      };
      const take = (message: FromServer): void => {
        if (!isIn) {
          if (message.type === "error") return giveUp(new ArteryError(message.code, message.error));
          if (message.type !== "joined") return;
          isIn = true;
          clearTimeout(limit);
          this.#welcome(message);
          return done();
        }
        this.#hear(message);
      };
      socket.onclose = () => {
        if (!isIn) return giveUp(new ArteryError("unreachable", "Artery can't be reached"));
        if (this.#socket === socket) this.#lost();
      };
    });
  }

  /** Looks at the keys in a message, and lets through only what's about people whose keys are good. */
  async #vet(message: FromServer, sealing: Sealing, isCurrent: () => boolean): Promise<FromServer | undefined> {
    switch (message.type) {
      case "joined": {
        // Also those who were met over a connection that broke before `people` had them.
        await sealing.ask({ do: "keep", devices: message.people.map((seen) => seen.device) });
        this.#refused.clear();
        const people: Seen[] = [];
        for (const seen of message.people) if (await this.#isGood(seen, sealing)) people.push(seen);
        // The next connection says anew who's here, and only they get a key.
        if (!isCurrent()) return undefined;
        await this.#newCompany(sealing);
        return { ...message, people };
      }
      case "join":
        if (!(await this.#isGood(message.person, sealing)) || !isCurrent()) return undefined;
        await this.#newCompany(sealing);
        return message;
      case "leave":
        this.#refused.delete(message.device);
        await sealing.ask({ do: "forget", device: message.device });
        await this.#newCompany(sealing);
        return message;
      case "key":
        // One that isn't right is as if it hadn't come, and what it locks stays silent.
        await sealing.ask({ do: "receive", device: message.device, number: message.number, box: message.box }).catch(() => undefined);
        return undefined;
      case "keys-sent":
        await sealing.ask({ do: "use", number: message.number, within: KEYS_TRAVEL });
        return undefined;
      default:
        return message;
    }
  }

  async #isGood(seen: Seen, sealing: Sealing): Promise<boolean> {
    try {
      await sealing.ask({ do: "meet", device: seen.device, person: seen.id, keys: seen.keys });
      return true;
    } catch (error) {
      const refusal: Refusal = { id: seen.id, name: seen.name, reason: error instanceof Unsealed ? error.why : "failed" };
      this.#refused.set(seen.device, refusal);
      this.#emit("refused", refusal);
      return false;
    }
  }

  /** Whenever somebody comes or leaves, the code is another, and so is the key. */
  async #newCompany(sealing: Sealing): Promise<void> {
    const code = (await sealing.ask({ do: "code" })) as string;
    this.#isKeyOld = true;
    this.#turning ??= this.#turnKeys(sealing).then(
      () => {
        this.#turning = undefined;
      },
      // Going on with the old key would let whoever left listen.
      (error: unknown) => {
        if (!this.#isOver()) this.#finish("encryption-failed", `A new key couldn't be made: ${String(error)}`);
      },
    );
    if (code === this.#safetyCode) return;
    this.#safetyCode = code;
    this.#emit("safety-code", { safetyCode: code });
  }

  /**
   * Makes new keys until one is newer than every change. None waits for the one before to be used, or whoever left in between
   * would have the longer to listen.
   */
  async #turnKeys(sealing: Sealing): Promise<void> {
    while (this.#isKeyOld && !this.#isOver()) {
      this.#isKeyOld = false;
      const { number, boxes } = await sealing.turn();
      if (boxes.length > 0) this.#say({ type: "keys", number, boxes });
      // Used even if nobody says that it arrived, so that whoever left can't go on listening.
      await sealing.ask({ do: "use", number, within: boxes.length > 0 ? KEYS_WITHIN : 0 });
      await wait(KEYS_APART);
    }
  }

  /** @internal What went through the encryption, and what it refused, for tests. */
  _counts(): Promise<unknown> | undefined {
    return this.#sealing?.ask({ do: "counts" });
  }

  #say(message: object): void {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
  }

  /** Takes in who's here, at the start and after each time away. */
  #welcome(message: Extract<FromServer, { type: "joined" }>): void {
    this.#me = message.device;
    this.#resume = message.resume;
    this.#setRights(message.can);
    this.#most = mostOf(message.most - 1);
    const here = new Set(message.people.map((seen) => seen.device));
    for (const person of [...this.#people.values()]) for (const device of [...person.devices]) if (!here.has(device)) this.#forget(device);
    for (const seen of message.people) {
      this.#meet(seen);
      const now = new Set(seen.tracks.map((track) => track.id));
      const person = this.#people.get(seen.id);
      for (const track of [...(person?.all ?? [])]) if (track.device === seen.device && !now.has(track.id)) this.#end(track);
      for (const track of seen.tracks) this.#add(seen.device, track);
    }
  }

  #setRights(can: Right[]): void {
    const isSame = this.#can.length === can.length && can.every((right) => this.#can.includes(right));
    this.#can = can;
    this._refused.clear();
    if (isSame) return;
    for (const source of [this.voice, this.camera, this.screen, this._screenSound]) if (!can.includes(rightFor(source.kind))) source._end();
    this.#emit("can", { can });
  }

  #hear(message: FromServer): void {
    switch (message.type) {
      case "answer":
        this.#answers.get(message.id)?.(message);
        break;
      case "join":
        this.#meet(message.person);
        for (const track of message.person.tracks) this.#add(message.person.device, track);
        break;
      case "leave":
        this.#forget(message.device);
        this.#fillSeats();
        break;
      case "track":
        this.#add(message.device, message.track);
        this.#catchUp();
        break;
      case "untrack": {
        const track = this.#find(message.track);
        if (track) this.#end(track);
        this.#fillSeats();
        break;
      }
      case "mute": {
        const track = this.#find(message.track);
        if (!track || track.muted === message.muted) break;
        track.muted = message.muted;
        if (track.isAnnounced) this.#emit("mute", { person: track.person, track, muted: track.muted });
        break;
      }
      case "restart":
        this.#restarts = true;
        return this.#catchUp();
      case "can":
        this.#setRights(message.can);
        this.#catchUp();
        break;
      case "error":
        // Whatever comes after we were let in is the end.
        this.#finish(message.code, message.error);
        break;
      default:
        break;
    }
  }

  #find(id: string): RemoteTrack | undefined {
    for (const person of this.#people.values()) for (const track of person.all) if (track.id === id) return track;
    return undefined;
  }

  #personOn(device: string): RemotePerson | undefined {
    return [...this.#people.values()].find((person) => person.devices.has(device));
  }

  #meet(seen: Seen): void {
    if (seen.device === this.#me) return;
    const known = this.#people.get(seen.id);
    const person = known ?? new RemotePerson(seen.id);
    person.name = seen.name;
    person.data = seen.data;
    person.devices.add(seen.device);
    if (known) return;
    this.#people.set(seen.id, person);
    this.#emit("join", { person });
  }

  #forget(device: string): void {
    const person = this.#personOn(device);
    if (!person) return;
    for (const track of person.all.filter((it) => it.device === device)) this.#end(track);
    person.devices.delete(device);
    if (person.devices.size > 0) return;
    this.#people.delete(person.id);
    this.#emit("leave", { person });
  }

  #add(device: string, seen: SeenTrack): void {
    const known = this.#find(seen.id);
    if (known) {
      if (known.muted !== seen.muted) this.#hear({ type: "mute", device, track: seen.id, muted: seen.muted });
      return;
    }
    const person = this.#personOn(device);
    if (person) person.all.push(new RemoteTrack(seen.id, seen.kind, person, device, seen.muted));
  }

  #end(track: RemoteTrack): void {
    const { person } = track;
    person.all.splice(person.all.indexOf(track), 1);
    if (track.seat) {
      track.seat.track = undefined;
      this.#sealing?.seated(track.seat.number, undefined);
    }
    track.seat = undefined;
    this.#sizes.unobserve(track.element);
    track.element.srcObject = null;
    track.element.remove();
    if (track.isAnnounced) this.#emit("untrack", { person, track, element: track.element });
    if (track.kind === "voice" && person.speaking && !person.all.some((it) => it.kind === "voice")) this.#setSpeaking(person, false);
  }

  /** @internal */
  _mute(kind: Kind, muted: boolean): void {
    const track = this.#sent[kind];
    if (track) this.#say({ type: "mute", track, muted });
  }

  /** @internal Brings the connection in line with what's sent and wanted. Many changes at once make one exchange. */
  _changed(): Promise<void> {
    this.#isStale = true;
    this.#exchange ??= this.#exchangeAll().finally(() => {
      this.#exchange = undefined;
    });
    return this.#exchange;
  }

  /** The same, when nobody waits for it. What can't be brought in line would only stay silent, so that's the end. */
  #catchUp(): void {
    this._changed().catch((error: unknown) => this.#finish("failed", `The connection couldn't be changed: ${String(error)}`));
  }

  async #exchangeAll(): Promise<void> {
    // Let whatever else is happening now be part of the same exchange.
    await Promise.resolve();
    while (this.#isStale && this.#state !== "ended") {
      this.#isStale = false;
      // Without a connection nothing can be exchanged. Coming back does it all again.
      if (this.#socket?.readyState !== WebSocket.OPEN || this.#isReconnecting) return;
      const peer = this.#peer ?? this.#openPeer();
      try {
        if (!(await this.#exchangeOnce(peer))) return;
      } catch (error) {
        // One that was closed meanwhile fails at whatever it was doing.
        if (this.#peer !== peer || this.#isOver()) return;
        throw error;
      }
    }
  }

  #openPeer(): RTCPeerConnection {
    const peer = new RTCPeerConnection({ bundlePolicy: "max-bundle", rtcpMuxPolicy: "require" });
    this.#peer = peer;
    this.#peers++;
    for (const seat of this.#seats) this.#sealing?.left(seat.number);
    this.#seats = [];
    this.#senders.clear();
    this.#sent = {};
    for (const person of this.#people.values()) for (const track of person.all) track.seat = undefined;
    peer.onconnectionstatechange = () => {
      if (this.#peer !== peer) return;
      if (peer.connectionState === "connected") this.#become("connected");
      if (peer.connectionState === "disconnected" || peer.connectionState === "failed") {
        if (this.#state === "connected") this.#become("reconnecting");
        this.#restarts = true;
        this.#catchUp();
      }
    };
    return peer;
  }

  /** What this browser sends now. */
  #outgoing(): { kind: Kind; track: MediaStreamTrack; muted: boolean }[] {
    const sources = [this.voice, this.camera, this.screen, this._screenSound];
    return sources.flatMap(({ kind, track, muted }) => (track && !this._refused.has(kind) ? [{ kind, track, muted }] : []));
  }

  /** One offer and its answer. False when the connection went meanwhile. */
  async #exchangeOnce(peer: RTCPeerConnection): Promise<boolean> {
    // What we send.
    const outgoing = this.#outgoing();
    for (const { kind, track } of outgoing) {
      const sender = this.#senders.get(kind);
      if (sender) {
        if (sender.sender.track !== track) await sender.sender.replaceTrack(track);
      } else {
        const sendEncodings = SIZES[kind];
        // A screen is mostly text, which has to be sharp more than smooth.
        if (kind === "screen" && !track.contentHint) track.contentHint = "detail";
        const made = peer.addTransceiver(track, { direction: "sendonly", ...(sendEncodings && { sendEncodings }) });
        this.#sealing?.lock(made.sender, kind, this.#peers);
        this.#senders.set(kind, made);
      }
    }
    for (const [kind, sender] of this.#senders) {
      if (outgoing.some((it) => it.kind === kind)) continue;
      // The section stays as it is, with nothing in it. Were it to rest, Artery would forget its streams, which Chromium and
      // Safari name only at their start, and a camera that was off couldn't come back.
      await sender.sender.replaceTrack(null);
    }
    // What we want. Your own sound from another of your devices would only be an echo.
    if (this.#can.includes("hear")) {
      for (const person of this.#people.values()) for (const track of person.all) if (this.#canSit(track)) this.#seat(peer, track);
      // One seat is always there, so that the connection is made before anybody speaks.
      if (this.#seats.length === 0 && outgoing.length === 0) this.#newSeat(peer, "audio");
    }
    if (this.#seats.length === 0 && this.#senders.size === 0) {
      this.#become("connected");
      return true;
    }

    if (this.#restarts) {
      this.#restarts = false;
      peer.restartIce();
    }
    await peer.setLocalDescription();
    const id = ++this.#offers;
    const sends = outgoing.map(({ kind, muted }) => ({ mid: this.#senders.get(kind)?.mid, track: kind, muted }));
    const seated = this.#seats.map((seat) => ({ seat, track: seat.track }));
    const wants = seated.map(({ seat, track }) => {
      if (!track) return { mid: seat.transceiver.mid, track: "" };
      track.told = sizeOf(track);
      return { mid: seat.transceiver.mid, track: track.id, size: track.told };
    });
    const answer = await this.#ask(id, { type: "offer", id, sdp: peer.localDescription?.sdp.replace(OWN_ADDRESSES, ""), sends, wants });
    if (!answer || this.#peer !== peer) return false;
    await peer.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    this.#sent = answer.tracks;
    for (const kind of answer.refused) this._refused.add(kind);
    // Muted while the offer was under way.
    for (const { kind, muted } of this.#outgoing()) if (sends.find((it) => it.track === kind)?.muted !== muted) this._mute(kind, muted);
    for (const { seat, track } of seated) if (track && seat.track === track) this.#present(track, seat);
    if (peer.connectionState === "connected") this.#become("connected");
    return true;
  }

  #ask(id: number, message: object): Promise<Extract<FromServer, { type: "answer" }> | undefined> {
    return new Promise((done) => {
      this.#answers.set(id, (answer) => {
        this.#answers.delete(id);
        done(answer);
      });
      this.#say(message);
    });
  }

  /** Whether a track has nowhere to arrive yet, and there's room for one more of its kind. If not, it waits for one to end. */
  #canSit(track: RemoteTrack): boolean {
    if (track.seat || (isSound(track.kind) && track.person.id === this.#myId())) return false;
    return this.#seats.filter((it) => it.track?.kind === track.kind).length < this.#most[track.kind];
  }

  /** Lets those in who waited for a track to end. */
  #fillSeats(): void {
    if (this.#can.includes("hear") && [...this.#people.values()].some((person) => person.all.some((track) => this.#canSit(track)))) this.#catchUp();
  }

  #seat(peer: RTCPeerConnection, track: RemoteTrack): void {
    const media = isSound(track.kind) ? "audio" : "video";
    let seat = this.#seats.find((it) => !it.track && it.transceiver.receiver.track.kind === media);
    seat ??= this.#newSeat(peer, media);
    seat.track = track;
    track.seat = seat;
    this.#sealing?.seated(seat.number, { device: track.device, kind: track.kind });
  }

  #newSeat(peer: RTCPeerConnection, media: "audio" | "video"): Seat {
    const transceiver = peer.addTransceiver(media, { direction: "recvonly" });
    // Artery passes on nothing else, and what browsers list besides would make the offer of a large call too long for it.
    const codecs = RTCRtpReceiver.getCapabilities(media)?.codecs.filter((codec) => CODECS.has(codec.mimeType.toLowerCase()));
    if (codecs?.length) transceiver.setCodecPreferences(codecs);
    const seat: Seat = { number: ++this.#lastSeat, transceiver, track: undefined };
    this.#sealing?.open(seat.transceiver.receiver, seat.number, this.#peers);
    this.#seats.push(seat);
    return seat;
  }

  /** Who we are, as our pass says. It isn't checked here: the server did. */
  #myId(): string | undefined {
    return this.#claims().sub;
  }

  #claims(): { iss?: string; call?: string; sub?: string } {
    try {
      const claims = this.pass.split(".")[1]?.replace(/-/g, "+").replace(/_/g, "/") ?? "";
      const bytes = Uint8Array.from(atob(claims), (c) => c.charCodeAt(0));
      return JSON.parse(new TextDecoder().decode(bytes)) as { iss?: string; call?: string; sub?: string };
    } catch {
      return {};
    }
  }

  /** Gives a track its element, and tells the page once it's there. */
  #present(track: RemoteTrack, seat: Seat): void {
    const media = seat.transceiver.receiver.track;
    const playing = track.element.srcObject instanceof MediaStream ? track.element.srcObject.getTracks()[0] : undefined;
    if (playing !== media) {
      track.element.srcObject = new MediaStream([media]);
      track.element.play().catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "NotAllowedError") this.#emit("silent", {});
      });
    }
    if (track.isAnnounced) return;
    track.isAnnounced = true;
    if (!isSound(track.kind)) this.#sizes.observe(track.element);
    this.#emit("track", { person: track.person, track, element: track.element });
  }

  /** Looks every second whether the connection is still alive, since a dead network says nothing. */
  #watch(): void {
    if (this.#isReconnecting || this.#state === "ended") return;
    const silent = performance.now() - this.#heardAt;
    if (silent > SILENT_FOR) return this.#lost();
    if (silent > PING_EVERY) this.#say({ type: "ping" });
    // Browsers give up on a path after half a minute, and some never start. Neither is waited for.
    const isThere = !this.#peer || this.#peer.connectionState === "connected";
    this.#tryingSince = isThere ? undefined : (this.#tryingSince ?? performance.now());
    if (this.#tryingSince !== undefined && performance.now() - this.#tryingSince > MEDIA_WITHIN) {
      this.#tryingSince = undefined;
      this.#restarts = true;
      this.#catchUp();
    }
  }

  /** Who's speaking, worked out here from what's played, as the server can't and mustn't know. */
  async #listen(): Promise<void> {
    for (const person of this.#people.values()) {
      const voices = person.all.filter((track) => track.kind === "voice" && track.seat && !track.muted);
      const levels = await Promise.all(voices.map((track) => this.#levelOf(track)));
      const now = performance.now();
      if (levels.some((level) => level > LOUD)) person.heardAt = now;
      if (this.#people.get(person.id) === person) this.#setSpeaking(person, person.heardAt > 0 && now - person.heardAt < HUSH);
    }
  }

  async #levelOf(track: RemoteTrack): Promise<number> {
    let level = 0;
    try {
      const stats = await track.seat?.transceiver.receiver.getStats();
      stats?.forEach((report: { type: string; audioLevel?: number }) => {
        if (report.type === "inbound-rtp") level = Math.max(level, report.audioLevel ?? 0);
      });
    } catch {
      // The connection closed while it was asked.
    }
    return level;
  }

  #setSpeaking(person: RemotePerson, speaking: boolean): void {
    if (person.speaking === speaking) return;
    person.speaking = speaking;
    this.#emit("speaking", { person, speaking });
  }

  /** The WebSocket is gone, or as good as gone. */
  #lost(): void {
    if (this.#isReconnecting || this.#state === "ended" || !this.#resume) return;
    this.#isReconnecting = true;
    const old = this.#socket;
    this.#socket = undefined;
    old?.close();
    for (const done of [...this.#answers.values()]) done(undefined);
    this.#become("reconnecting");
    void this.#comeBack();
  }

  async #comeBack(): Promise<void> {
    const since = performance.now();
    for (let tries = 0; this.#state !== "ended"; tries++) {
      await wait(RETRY_AFTER[Math.min(tries, RETRY_AFTER.length - 1)] ?? 0);
      try {
        await this.#tryBack();
        if (this.#isOver()) return;
        this.#isReconnecting = false;
        if (this.#peer?.connectionState !== "connected") this.#restarts = this.#peer !== undefined;
        else this.#become("connected");
        return this.#catchUp();
      } catch (error) {
        const known = error instanceof ArteryError ? error : new ArteryError("not-renewed", error instanceof Error ? error.message : "The pass couldn't be renewed");
        const isWaiting = PASSING.has(known.code);
        if (!isWaiting || performance.now() - since > GIVE_UP_AFTER) return this.#finish(known.code, known.message);
      }
    }
  }

  #isOver(): boolean {
    return this.#state === "ended";
  }

  /** Takes the old place in the call back, or joins again when it's gone. */
  async #tryBack(): Promise<void> {
    if (this.#resume) {
      try {
        return await this.#connect({ type: "resume", token: this.#resume });
      } catch (error) {
        if (!(error instanceof ArteryError) || error.code !== "gone") throw error;
        this.#resume = "";
      }
    }
    // Everything starts over: the server knows nothing of the old connection.
    this.#peer?.close();
    this.#peer = undefined;
    try {
      await this.#connect(await this.#joining());
    } catch (error) {
      if (!(error instanceof ArteryError) || !STALE.has(error.code) || !this.options.renew || this.#isOver()) throw error;
      this.pass = await this.options.renew();
      await this.#connect(await this.#joining());
    }
  }

  #finish(code: string, message: string): void {
    if (this.#state === "ended") return;
    this.#ending = new ArteryError(code, message);
    this.#say({ type: "leave" });
    for (const timer of this.#timers) clearInterval(timer);
    removeEventListener("pagehide", this.#onPageHide);
    removeEventListener("online", this.#onOnline);
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close(1000);
    this.#peer?.close();
    this.#sealing?.end();
    for (const source of [this.voice, this.camera, this.screen, this._screenSound]) source._end();
    for (const done of [...this.#answers.values()]) done(undefined);
    for (const person of this.#people.values()) for (const track of [...person.all]) this.#end(track);
    this.#people.clear();
    this.#become("ended");
    this.#emit("end", { code, message });
  }
}

/**
 * Joins the call that a pass is for. Events wait until you have the call, so listeners that you add right after `await join()`
 * miss nothing. Your server signs the pass. The call is encrypted end to end, which **no cryptographer
 * has reviewed**. A browser that can't do that fails with `encryption-unsupported`, and never joins without it by itself.
 */
export async function join(pass: string, options: JoinOptions = {}): Promise<Call> {
  // A word that isn't known must not pass for either.
  if (options.encryption !== undefined && options.encryption !== "end-to-end" && options.encryption !== "transport") throw new ArteryError("bad-option", "`encryption` is end-to-end or transport");
  const call = new Call(pass, options);
  await call._start();
  call._check();
  call._release();
  return call;
}
