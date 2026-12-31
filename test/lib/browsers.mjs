// Real browsers with tones for voices. Each person sends a frequency of their own, and what the others hear is measured
// from the sound itself, so that a counter going up is never taken for somebody being heard.
import { createServer } from "node:http";
import { pass as signed, until } from "./artery.mjs";

const { chromium, firefox, webkit } = await import(process.env.PLAYWRIGHT ?? "playwright-core");

const PAGE = `<!doctype html><title>Artery test</title><button id="go">go</button><script type="module">
import { join } from "SERVER/artery.js";
const context = new AudioContext();
document.querySelector("#go").onclick = () => context.resume();
const ears = new Map();
window.audioState = () => context.state;
window.log = [];
window.tone = (frequency) => {
  const oscillator = new OscillatorNode(context, { frequency });
  const gain = new GainNode(context, { gain: 0.4 });
  const out = context.createMediaStreamDestination();
  oscillator.connect(gain).connect(out);
  oscillator.start();
  return out.stream.getAudioTracks()[0];
};
window.enter = async (pass, options = {}) => {
  const call = (window.call = await join(pass, { server: window.arteryServer ?? "SERVER", ...options, ...(options.renews ? { renew: () => window.renew() } : {}) }));
  for (const type of ["join", "leave", "track", "untrack", "mute", "can", "speaking", "state", "silent", "end", "refused", "safety-code"]) {
    call.addEventListener(type, ({ detail }) => window.log.push({ type, at: performance.now(), person: detail.person?.id, kind: detail.track?.kind, muted: detail.muted, speaking: detail.speaking, state: detail.state, code: detail.code, can: detail.can, id: detail.id, reason: detail.reason, safetyCode: detail.safetyCode }));
  }
  return call.people.map((person) => person.id);
};
window.speak = (frequency, options = {}) => call.voice.on({ track: tone(frequency), ...options });
// The strongest frequency of each voice, how loud it is, and how much louder than everything that isn't it.
window.listen = async (ms = 400) => {
  for (const person of call.people) for (const track of person.tracks) {
    if (track.element.tagName !== "AUDIO") continue;
    const media = track.element.srcObject?.getAudioTracks()[0];
    if (!media || ears.get(track.id)?.media === media) continue;
    const analyser = new AnalyserNode(context, { fftSize: 8192, smoothingTimeConstant: 0 });
    context.createMediaStreamSource(new MediaStream([media])).connect(analyser);
    ears.set(track.id, { media, analyser });
  }
  await new Promise((done) => setTimeout(done, ms));
  const heard = [];
  for (const person of call.people) for (const track of person.tracks) {
    const ear = ears.get(track.id);
    if (!ear) continue;
    const bins = new Float32Array(ear.analyser.frequencyBinCount);
    ear.analyser.getFloatFrequencyData(bins);
    const width = context.sampleRate / ear.analyser.fftSize;
    let top = 0;
    bins.forEach((level, i) => { if (i * width > 100 && i * width < 6000 && level > bins[top]) top = i; });
    let rest = -Infinity;
    bins.forEach((level, i) => { if (i * width > 100 && i * width < 6000 && Math.abs(i - top) * width > 60 && Math.abs(i - 2 * top) * width > 60 && Math.abs(i - 3 * top) * width > 60) rest = Math.max(rest, level); });
    heard.push({ person: person.id, kind: track.kind, frequency: Math.round(top * width), level: Math.round(bins[top]), over: Math.round(bins[top] - rest) });
  }
  return heard;
};
window.received = async () => {
  const peer = window.peers.at(-1);
  const all = [];
  (await peer.getStats()).forEach((r) => { if (r.type === "inbound-rtp") all.push({ kind: r.kind, mid: r.mid, packets: r.packetsReceived, lost: r.packetsLost, jitter: r.jitter, concealed: r.concealedSamples, silent: r.silentConcealedSamples, total: r.totalSamplesReceived, frames: r.framesDecoded, width: r.frameWidth }); });
  return all;
};
// How the media goes to the server: what's been chosen among its addresses.
window.route = async () => {
  const all = [...(await window.peers.at(-1).getStats()).values()];
  const pair = all.find((r) => r.type === "candidate-pair" && r.state === "succeeded" && (r.nominated || r.selected));
  const far = all.find((r) => r.id === pair?.remoteCandidateId);
  return { protocol: far?.protocol, address: far?.address ?? far?.ip, port: far?.port };
};
// A picture that moves, in one colour of each person's own.
window.picture = (colour, width = 1280, height = 720) => {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const brush = canvas.getContext("2d");
  let at = 0;
  setInterval(() => {
    brush.fillStyle = colour;
    brush.fillRect(0, 0, width, height);
    brush.fillStyle = "#fff";
    brush.fillRect((at = (at + 9) % width), 0, 20, height / 10);
    for (let i = 0; i < 40; i++) { brush.fillStyle = "hsl(" + Math.random() * 360 + " 50% 50%)"; brush.fillRect(Math.random() * width, height * 0.9, 30, height * 0.1); }
  }, 33);
  return canvas.captureStream(30).getVideoTracks()[0];
};
window.film = (colour, options = {}) => call.camera.on({ track: picture(colour), ...options });
window.share = (colour) => call.screen.on({ track: picture(colour, 1600, 900) });
// Puts everyone's pictures in the page, so wide.
window.hang = (width) => { for (const person of call.people) for (const track of person.tracks) if (track.element.tagName === "VIDEO") { track.element.style.width = width + "px"; document.body.append(track.element); } };
// What each picture shows in the middle, how wide it is, and whether it moves, all by what's drawn: some browsers count no
// frames of a call. The strip at the bottom changes with every frame that's sent.
const glance = (video) => {
  const brush = Object.assign(document.createElement("canvas"), { width: 64, height: 36 }).getContext("2d");
  if (video.videoWidth) brush.drawImage(video, 0, 0, 64, 36);
  return { colour: [...brush.getImageData(32, 16, 1, 1).data].slice(0, 3), strip: brush.getImageData(0, 33, 64, 3).data };
};
window.look = async (ms = 500) => {
  const all = call.people.flatMap((person) => person.tracks.filter((t) => t.element.tagName === "VIDEO").map((track) => ({ person, track })));
  const before = all.map(({ track }) => glance(track.element).strip);
  await new Promise((done) => setTimeout(done, ms));
  return all.map(({ person, track }, i) => {
    const { colour, strip } = glance(track.element);
    return { person: person.id, kind: track.kind, width: track.element.videoWidth, colour, moves: strip.some((value, n) => Math.abs(value - before[i][n]) > 24) };
  });
};
window.ready = true;
</script>`;

/** A page of an app of its own, from another origin than Artery's. */
export async function startPages(artery, headers = {}) {
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
    response.end(PAGE.replaceAll("SERVER", artery.url));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://localhost:${server.address().port}/`, close: () => server.close() };
}

export const launchers = {
  chromium: () => chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] }),
  // WebKit for Linux isn't Safari's: its microphone sends a hum, whatever was said. There Chromium takes its place, and
  // `./test.sh all` on a Mac, before each version, is what tries Safari's engine.
  webkit: () => (process.platform === "linux" ? launchers.chromium() : webkit.launch()),
  firefox: () => firefox.launch({ firefoxUserPrefs: { "media.navigator.streams.fake": true, "media.navigator.permission.disabled": true, "media.autoplay.default": 0, "media.autoplay.blocking_policy": 0, "media.peerconnection.ice.loopback": true } }),
};

/**
 * Starts these browsers, all of them or none: if one can't, the others are closed, since a browser that's left open keeps
 * the tests from ever ending.
 */
export async function startBrowsers(kinds = Object.keys(launchers), using = launchers) {
  const started = await Promise.allSettled(kinds.map((kind) => using[kind]()));
  const failed = started.flatMap(({ reason }, i) => (reason ? [[kinds[i], String(reason.message ?? reason).split("\n")[0]]] : []));
  if (failed.length === 0) return Object.fromEntries(started.map(({ value }, i) => [kinds[i], value]));
  await Promise.all(started.map(({ value }) => value?.close()));
  throw new Error(`${failed.map(([kind, why]) => `${kind} can't start (${why})`).join("; ")}. To install the browsers: cd test && npx playwright-core install chromium firefox webkit`);
}

/** A page with its own storage. Playwright doesn't let WebKit's pages wait for each other, so each has a context. */
export async function openPage(browser, pages, { server, prepare } = {}) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(String(error)));
  // The connections that artery.js makes, for their statistics.
  await page.addInitScript((address) => {
    window.arteryServer = address;
    window.peers = [];
    const Real = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Real { constructor(...given) { super(...given); window.peers.push(this); } };
  }, server);
  await prepare?.(page);
  await page.goto(pages.url);
  await page.waitForFunction(() => window.ready);
  await page.click("#go");
  return page;
}

export async function enter(page, call, person, { frequency, claims, options } = {}) {
  const people = await page.evaluate(([pass, options]) => window.enter(pass, options), [signed(call, person, claims), options]);
  if (frequency) await page.evaluate((f) => window.speak(f), frequency);
  return people;
}

export const listen = (page) => page.evaluate(() => window.listen());
export const isTone = (heard, frequency) => heard && Math.abs(heard.frequency - frequency) <= 12 && heard.level > -60 && heard.over > 15;

/** Waits until a page hears exactly these people, each at their own frequency. */
export async function hears(page, expected, within = 15_000) {
  let last;
  try {
    return await until("", async () => {
      last = (await listen(page)).filter((h) => h.kind === "voice");
      const names = Object.keys(expected);
      return last.length === names.length && names.every((n) => isTone(last.find((h) => h.person === n), expected[n])) && last;
    }, within);
  } catch {
    throw new Error(`Expected ${JSON.stringify(expected)} and heard ${JSON.stringify(last)}; ${await describe(page)}`);
  }
}

/** Waits until a page hears nothing at all of somebody, though the track may still be there. */
export const hearsNothingOf = (page, person, within = 5000) =>
  until(`silence from ${person}`, async () => {
    const heard = (await listen(page)).find((h) => h.person === person);
    return !heard || heard.level === null || heard.level < -80;
  }, within);

export const events = (page, type) => page.evaluate((t) => window.log.filter((e) => e.type === t), type);
export const state = (page) => page.evaluate(() => window.call.state);

/** Everything there is to know about a page whose sound didn't come. */
export const describe = async (page) =>
  `${await page.evaluate(async () => {
    const peers = [];
    for (const peer of window.peers) {
      const pairs = [];
      if (peer.connectionState !== "closed") (await peer.getStats()).forEach((r) => { if (["candidate-pair", "local-candidate", "remote-candidate", "inbound-rtp", "transport"].includes(r.type)) pairs.push(`${r.type} ${r.state ?? r.dtlsState ?? r.address ?? r.packetsReceived} ${r.candidateType ?? ""} ${r.requestsSent ?? ""}/${r.responsesReceived ?? ""}`); });
      peers.push({ connection: peer.connectionState, ice: peer.iceConnectionState, gathering: peer.iceGatheringState, signaling: peer.signalingState, pairs, ice_lines: peer.remoteDescription?.sdp.split("\r\n").filter((l) => /^(m=|a=(ice|setup|candidate|send|recv|inactive))/.test(l)) });
    }
    const counts = await Promise.resolve(window.call?._counts()).catch(String);
    return JSON.stringify({ state: window.call?.state, counts, contexts: window.audioState?.(), hidden: document.visibilityState, peers, log: window.log.slice(-12) }, null, 1);
  })} ${page.errors}`;

export const look = (page) => page.evaluate(() => window.look());
const near = (a, b) => a.every((value, i) => Math.abs(value - b[i]) < 60);

/** Waits until a page sees these people, each in their own colour, moving, and as wide as `width` says. */
export async function sees(page, expected, { width = () => true, kind = "camera", within = 20_000 } = {}) {
  let last;
  try {
    return await until("", async () => {
      last = (await look(page)).filter((l) => l.kind === kind);
      const names = Object.keys(expected);
      return last.length === names.length && names.every((n) => last.some((l) => l.person === n && near(l.colour, expected[n]) && l.moves && width(l.width))) && last;
    }, within);
  } catch {
    throw new Error(`Expected ${JSON.stringify(expected)} and saw ${JSON.stringify(last)}; ${await describe(page)}`);
  }
}
