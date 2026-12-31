# The trial

Could calls stand on [blood-webrtc](https://github.com/s4wave/blood-webrtc), a young port of Pion, with the official Blood
0.0.28? **They can, for small calls and with care.** This is what we measured, on 31 December 2026, on a Mac with 10 cores
that was also busy with other work. `test/trial.mjs` and `test/load.mjs` print the numbers again.

## The library

At commit `3b036b3`, with blood-crypto at `0116280`. [Security](SECURITY.md#what-we-found-when-we-read-them) has what we
found on reading them.

- It builds. Its own tests pass: 673 of 673, and 48 of 48 in blood-crypto. So do its 11 against Pion. We didn't run its
  `interop/ice` and `interop/media`.
- Four faults showed in use, and Artery gets around each. Its retry timer for DTLS does nothing, so that at 20% loss somebody could wait 7 to 10
  seconds to be heard. Artery sends those packets again itself, and the longest of 60 tries is now 0.6 seconds. It also
  takes offers that leave sections out, which Artery refuses. The other two are about Firefox and about addresses that
  change, below.

## Two browsers

Chromium 1254, WebKit 2388 and Firefox 1572 as Playwright builds them, headless, with made-up microphones. Each sends a tone of its own, and
the other's page measures which one it hears, 16 times in 6 seconds. "Made up" is the share of sound that a browser had
to invent for what was missing, the better and the worse of the two.

| Network | Chromium, Chromium | Chromium, WebKit | WebKit, WebKit |
|---|---|---|---|
| Nothing wrong | 0.5 s, 16/16, 2.7–2.8% | 1.0 s, 16/16, 0% | 0.9 s, 16/16, 1.0–1.2% |
| 1% lost | 0.4 s, 16/16, 2.4% | 1.0 s, 16/16, 2.1–2.2% | 1.0 s, 16/16, 1.4–3.3% |
| 5% lost | 0.9 s, 16/16, 9–10% | 1.0 s, 16/16, 12% | 0.9 s, 16/16, 10–12% |
| 10% lost, 30 ms of jitter | 0.9 s, 16/16, 6–20% | 1.0 s, 16/16, 22–24% | 0.9 s, 16/16, 4–16% |
| 20% lost, 80 ms away, 40 ms of jitter, 5% repeated | 1.9 s, 16/16, 15–30% | 2.0 s, **15/16**, 16–33% | 1.4 s, **15/16**, 18–34% |

| Network | Firefox, Firefox | Firefox, Chromium | Firefox, WebKit |
|---|---|---|---|
| Nothing wrong | 0.9 s, 16/16, 0–0.1% | 0.9 s, 16/16, 0–0.2% | 1.0 s, 16/16, 0–0.2% |
| 1% lost | 0.9 s, 16/16, 2.8–3.4% | 0.9 s, 16/16, 1.4–2.9% | 1.0 s, 16/16, 2.5–2.6% |
| 5% lost | 0.9 s, 16/16, 9–10% | 0.9 s, 16/16, 8–10% | 1.0 s, 16/16, 13% |
| 10% lost, 30 ms of jitter | 0.9 s, **15/16**, 9–22% | 0.9 s, 16/16, 7–20% | 1.0 s, 16/16, 5–20% |
| 20% lost, 80 ms away, 40 ms of jitter, 5% repeated | 1.9 s, 16/16, 14–34% | 1.4 s, 16/16, 17–33% | 2.0 s, **14/16**, 13–33% |

First, how long until both heard each other, then how often the right tone was there, then what was made up. At 20% loss a
call is there, and isn't pleasant: voices aren't sent twice.

**Firefox** found two faults that the others let pass: codecs matched by their number instead of their name, which was ours, and
header extensions where they didn't belong, which is the library's.

## Other ways in

`test/ways.test.mjs` gives the browsers a single way each time.

- **IPv6 alone:** all three engines, with addresses of this computer.
- **No UDP:** all three pairs of engines went over to TCP and heard each other within two seconds. A TCP connection that was cut
  was made again, and everybody heard everybody.
- **Another port in the middle of a call**, as routers give them: at first nobody heard anything for 37 seconds, since the
  library stays with the address it knows. Now Chromium and WebKit hear again after about 3 seconds and Firefox after 6.

## Load

People made with Pion, which shares no code with Artery. Each sends 50 packets of voice a second to nine others.

| Calls | People | Streams out | CPU, of one core | Memory | Arrived | Delay, half | Delay, 99% |
|---|---|---|---|---|---|---|---|
| 5 | 50 | 450 | 28% | 29 MB | 100% | 0.3 ms | 0.7 ms |
| 10 | 100 | 900 | 57% | 46 MB | 100% | 0.2 ms | 1.1 ms |
| 15 | 150 | 1350 | 83% | 63 MB | 100% | 0.6 ms | 9.5 ms |
| 18 | 180 | 1620 | 82% | 73 MB | **76%** | 253 ms | 320 ms |

**It used to break between 150 and 180 people in calls of ten**, since one thread does all the calls. Then every call suffered
at once: packets waited a quarter of a second, and the rest were lost. That's why Artery now says `busy` to anyone new once
that thread works three quarters of the time. In the same test it let 136 people in one time and 119 another, turned the next away, and everything
that those inside said arrived. The load came from the same Mac, so a machine of its own may do better. An earlier run had 1 packet
in 100 waiting for half a second at 100 people. Load of cameras wasn't measured.

**These are figures for loopback.** Nearly all the time goes into the system's call for sending a packet. To the Mac's address on its
own network, the same call took more than twice as long: 50 people cost 66% instead of 29%, so Artery would be full at about 60.
We haven't measured Linux on a real network, so try it before you count on a number.

## Encryption

Ten people in one call in Chromium, eight speaking and two of them with a camera, three times each way on the same Mac (`test/cost.mjs`):

| | CPU, ten browsers and Artery together | Delay from one page to another |
|---|---|---|
| Encrypted end to end | 197 to 200% of a core | 69, 80 and 81 ms |
| Only to Artery | 136 to 147% | 80, 81 and 84 ms |

So it costs each browser about a twentieth of a core more, and no delay that we could measure. The delay is the middle one of 20, from a tone that
begins in one page to its sound in another, and other work ran on the Mac. A new key takes the sender about 30 ms with ten people, 70 with 25 and 280 with
100, in the worker, with a pause for frames after each person.

## Over time

- **13 minutes of coming and going**, 2489 joins, a third of them vanishing without a word: none failed, 3.1 million packets
  heard, none by the wrong person, and all descriptors given back.
- **Memory doesn't grow.** On Linux, 16,892 joins in 8 minutes kept it between 137 and 144 MB after the first half minute, and
  every descriptor came back. It's that high because a third of those who left vanished, and they're kept for 15 seconds. The
  C library holds on to most of it afterwards, for the next ones. On macOS `ps` shows a slow climb, which isn't one: it counts
  pages that were given back. What was in use stayed at 10.0 MB from 1,135 joins to 10,002.
- **Killed in the middle of a call** and started again: people heard each other 1.9 seconds after it was back.
- **A network gone for 8 seconds:** heard again after 0.4 seconds.

## The container

61 MB, not root, and 5 to 13 MB of memory in use. Chromium and WebKit heard each other through it, on one processor core too.
Docker on macOS passes UDP through a program of its own, so this shows that the container works, and nothing about its speed,
nor how addresses look to it on Linux.

## Not tried

- Real Chrome, Safari and Firefox, phones, and real microphones and cameras.
- A real network: other houses, NAT, mobile data, a firewall, a proxy that only lets HTTPS out. Everything here was on one computer.
- More than 10 people in one call with real browsers.
- A machine with an Intel or AMD processor.
