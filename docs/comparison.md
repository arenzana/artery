# Artery beside LiveKit

What the same voice calls cost two servers. [LiveKit](https://github.com/livekit/livekit) is a well-known open-source one,
in Go. Like Artery, it passes on what each person sends, without mixing it.

Medians of three runs each on 2026-12-31, with the lowest and highest:

| People, in calls of ten | | Artery | LiveKit 1.14.1 |
|---|---|---|---|
| 50 | Processor, of one core | 23% (23 to 27) | 62% (60 to 65) |
| | Memory | 18 MB (18 to 19) | 191 MB (187 to 194) |
| | Sound that arrived | 100% | 100% |
| 100 | Processor, of one core | 45% (41 to 48) | 130% (121 to 133) |
| | Memory | 31 MB (31 to 31) | 331 MB (323 to 367) |
| | Sound that arrived | 99.78% (99.49 to 100) | 100% |

## How

Each person sends 50 packets of 100 bytes a second, and gets everyone else's in their call. The callers are the same
program for both, on Pion, with LiveKit's own Go library for LiveKit. The servers took turns, each alone in a container
without limits, and the callers were in another. The numbers are Docker's, over eight seconds, two after everyone was in.
LiveKit had its own defaults but for its ports.

To repeat it, with Docker and Go:

```sh
docker build -t artery-test .
test/compare/run.sh
```

## What it doesn't say

- **It's one computer,** an Apple laptop running Linux in Docker, busy with other work at the time. That's likely why
  Artery lost a few packets in two of its runs with 100 people. Another machine gives other numbers.
- **LiveKit does more.** It says who's speaking, has rooms across many servers, recording, phone calls and libraries for
  many systems, and years of use. Part of what it costs is that.
- **LiveKit grows further on one machine.** It uses every core. Artery uses one for its media, and turns new people away
  when that's three quarters busy: about 130 in calls of ten here.
- **Only voices.** Cameras and screens weren't compared.
- **The network costs the same.** Each voice goes once to each listener with either.
