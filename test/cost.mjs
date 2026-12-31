// What the encryption costs: ten people in one call in Chromium, all speaking and two with cameras, with it and without.
// It prints numbers for docs/TRIAL.md. The delay is from a voice that starts in one page to its sound in another.
import { execFileSync } from "node:child_process";
import { sleep, startArtery } from "./lib/artery.mjs";
import { enter, openPage, startBrowsers, startPages } from "./lib/browsers.mjs";

const PEOPLE = Number(process.argv[2] ?? 10);
const rounds = Number(process.argv[3] ?? 3);
/** Seconds of processor that every process begun from here has used. */
function used(root) {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,time="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/));
  const ours = new Set([String(root)]);
  for (let grew = true; grew; ) { grew = false; for (const [pid, parent] of rows) if (ours.has(parent) && !ours.has(pid)) { ours.add(pid); grew = true; } }
  return rows.filter(([pid]) => ours.has(pid) && pid !== String(root)).reduce((sum, [, , time]) => sum + time.split(":").reduce((s, part) => s * 60 + Number(part), 0), 0);
}
const middle = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
for (let round = 0; round < rounds; round++) for (const encryption of round % 2 ? ["end-to-end", "transport"] : ["transport", "end-to-end"]) {
  const artery = await startArtery();
  const pages = await startPages(artery);
  const { chromium } = await startBrowsers(["chromium"]);
  const people = [];
  for (let i = 0; i < PEOPLE; i++) {
    const page = await openPage(chromium, pages);
    await enter(page, "cost", `p${i}`, { options: { encryption } });
    if (i > 1) await page.evaluate((f) => window.speak(f), 300 + i * 100);
    if (i > PEOPLE - 3) await page.evaluate(() => window.film("rgb(200 0 0)"));
    people.push(page);
  }
  await people[0].evaluate(() => {
    const context = new AudioContext(), gain = (window.gate = new GainNode(context, { gain: 0 })), out = context.createMediaStreamDestination();
    const tone = new OscillatorNode(context, { frequency: 2500 });
    tone.connect(gain).connect(out); tone.start();
    return window.call.voice.on({ track: out.stream.getAudioTracks()[0] });
  });
  await sleep(4000);
  const before = used(process.pid);
  const began = Date.now();
  const delays = [];
  for (let i = 0; i < 20; i++) {
    const heard = people[1].evaluate(() => new Promise((done) => {
      const track = window.call.people.find((p) => p.id === "p0").tracks[0];
      const context = (window.ear ??= new AudioContext());
      const analyser = new AnalyserNode(context, { fftSize: 256 });
      const source = context.createMediaStreamSource(new MediaStream([track.element.srcObject.getAudioTracks()[0]]));
      source.connect(analyser);
      const wave = new Float32Array(256);
      const end = Date.now() + 3000;
      const look = setInterval(() => {
        analyser.getFloatTimeDomainData(wave);
        const isLoud = wave.some((v) => Math.abs(v) > 0.05);
        if (isLoud || Date.now() > end) { clearInterval(look); source.disconnect(); done(isLoud ? performance.timeOrigin + performance.now() : NaN); }
      }, 2);
    }));
    await sleep(300);
    const said = await people[0].evaluate(() => { window.gate.gain.value = 0.5; return performance.timeOrigin + performance.now(); });
    delays.push((await heard) - said);
    await people[0].evaluate(() => { window.gate.gain.value = 0; });
    await sleep(400);
  }
  const cpu = (100 * (used(process.pid) - before)) / ((Date.now() - began) / 1000);
  const good = delays.filter((d) => !Number.isNaN(d));
  const counts = encryption === "transport" ? "" : `; ${JSON.stringify(await people[1].evaluate(() => window.call._counts()))}`;
  console.log(`${encryption}: ${cpu.toFixed(0)}% of a core for ${PEOPLE} browsers and Artery; delay ${middle(good).toFixed(0)} ms in the middle, ${Math.min(...good).toFixed(0)} to ${Math.max(...good).toFixed(0)}, ${good.length} of 20${counts}`);
  await chromium.close(); pages.close(); await artery.stop();
}
