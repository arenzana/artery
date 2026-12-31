// The trial: two browsers with voices, over loopback and through a network that gets worse. It prints numbers for docs/TRIAL.md.
import { freePort, sleep, startArtery } from "./lib/artery.mjs";
import { enter, hears, launchers, listen, isTone, openPage, startPages } from "./lib/browsers.mjs";
import { startNetwork } from "./lib/network.mjs";

const conditions = [
  ["nothing wrong", {}],
  ["1% lost", { loss: 0.01 }],
  ["5% lost", { loss: 0.05 }],
  ["10% lost, 30 ms of jitter", { loss: 0.1, jitter: 30 }],
  ["20% lost, 80 ms away, 40 ms of jitter, 5% repeated", { loss: 0.2, delay: 80, jitter: 40, duplicate: 0.05 }],
];
const pairs = (process.argv[2] ?? "chromium-chromium,chromium-webkit,webkit-webkit").split(",").map((p) => p.split("-"));
const seconds = Number(process.argv[3] ?? 6);
for (const [a, b] of pairs) {
  const [one, two] = [await launchers[a](), await launchers[b]()];
  for (const [name, how] of conditions) {
    const network = await startNetwork({ seed: 7, ...how });
    const ports = [await freePort(), await freePort(), await freePort()];
    network.target = ports[2];
    const artery = await startArtery({ ports, env: { MEDIA_ADDRESSES: network.address } });
    const pages = await startPages(artery);
    const [maya, leo] = [await openPage(one, pages), await openPage(two, pages)];
    let line = `${a} with ${b}, ${name}: `;
    try {
      await enter(maya, "trial", "maya", { frequency: 440 });
      const began = Date.now();
      await enter(leo, "trial", "leo", { frequency: 1000 });
      await Promise.all([hears(maya, { leo: 1000 }, 20_000), hears(leo, { maya: 440 }, 20_000)]);
      line += `both heard within ${Date.now() - began} ms`;
      let [good, all] = [0, 0];
      const end = Date.now() + seconds * 1000;
      while (Date.now() < end) for (const [page, person, f] of [[maya, "leo", 1000], [leo, "maya", 440]]) { all++; if (isTone((await listen(page)).find((h) => h.person === person), f)) good++; }
      const share = async (page) => { const r = (await page.evaluate(() => window.received())).find((x) => x.packets > 0); return `${r.packets} packets, ${r.lost} lost, ${((100 * (r.concealed - r.silent)) / r.total).toFixed(1)}% concealed`; };
      line += `; the right tone in ${good} of ${all} looks; ${a} got ${await share(maya)}; ${b} got ${await share(leo)}`;
    } catch (error) { line += `FAILED: ${error.message}`; }
    console.log(line);
    await maya.context().close(); await leo.context().close();
    await artery.stop(); pages.close(); network.close();
  }
  await one.close(); await two.close();
}
process.exit(0);
