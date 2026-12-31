// A client that only has the WebSocket, for everything that needs no sound.
import { sleep } from "./artery.mjs";

export async function joinBare(artery, pass, first = { type: "join", pass }, headers = {}) {
  // On a small machine a test's crowd can fill Artery, which says to try again later. So that's what this does.
  for (const began = Date.now(); ; ) {
    try {
      return await joinOnce(artery, pass, first, headers);
    } catch (error) {
      if (error.code !== "busy" || Date.now() - began > 20_000) throw error;
      await sleep(250);
    }
  }
}

async function joinOnce(artery, pass, first, headers) {
  const socket = new WebSocket(`${artery.url.replace("http", "ws")}/v1/join`, { headers });
  const waiting = [];
  const messages = [];
  const bare = {
    socket, messages,
    say: (message) => socket.send(typeof message === "string" ? message : JSON.stringify(message)),
    close: (code = 1000) => socket.close(code),
    /** The next message of a type, or of several, that nobody has asked for yet. */
    next: (type, within = 5000) =>
      new Promise((done, fail) => {
        const at = messages.findIndex((m) => [type].flat().includes(m.type) && !m.isTaken);
        if (at >= 0) { messages[at].isTaken = true; return done(messages[at]); }
        const timer = setTimeout(() => fail(new Error(`No ${type} within ${within} ms: ${JSON.stringify(messages)}`)), within);
        waiting.push({ type, done: (m) => { clearTimeout(timer); done(m); } });
      }),
  };
  bare.closed = new Promise((done) => socket.addEventListener("close", (event) => done(event.code)));
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    messages.push(message);
    const at = waiting.findIndex((w) => [w.type].flat().includes(message.type));
    if (at >= 0) { message.isTaken = true; waiting.splice(at, 1)[0].done(message); }
  });
  await new Promise((done, fail) => {
    socket.addEventListener("open", done);
    socket.addEventListener("error", () => fail(new Error("The WebSocket didn't open")));
  });
  if (first) {
    bare.say(first);
    const reply = await bare.next(["joined", "error"]);
    if (reply.type === "error") throw Object.assign(new Error(reply.error), { code: reply.code });
    bare.joined = reply;
  }
  return bare;
}

/** An offer without a browser, whose sections are ["audio" or "video", "sendonly" or "recvonly"]. No media ever comes of it. */
export function sdpOf(sections) {
  const lines = ["v=0", "o=- 1 1 IN IP4 127.0.0.1", "s=-", "t=0 0", `a=group:BUNDLE ${sections.map((_, i) => i).join(" ")}`];
  for (const [i, [media, direction]] of sections.entries()) {
    const [number, codec] = media === "audio" ? [111, "opus/48000/2"] : [96, "VP8/90000"];
    lines.push(`m=${media} 9 UDP/TLS/RTP/SAVPF ${number}`, "c=IN IP4 0.0.0.0", "a=rtcp:9 IN IP4 0.0.0.0", "a=ice-ufrag:abcd", "a=ice-pwd:abcdefghijklmnopqrstuvwx", `a=fingerprint:sha-256 ${Array(32).fill("AB").join(":")}`, "a=setup:actpass", `a=mid:${i}`, `a=${direction}`, "a=rtcp-mux", `a=rtpmap:${number} ${codec}`);
  }
  return [...lines, ""].join("\r\n");
}
