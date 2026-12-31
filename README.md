<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-on-dark.svg">
    <img src="brand/logo.svg" width="220" alt="Artery">
  </picture>
</p>

<p align="center">Voice and video calls for any app, from one small server of your own.</p>

![A great tree whose red sap reaches seven treehouses, with someone talking in each](brand/treehouses.webp)

> **Early days.** Calls work between Chrome's, Safari's and Firefox's engines, with voices, cameras and screens, on one
> computer so far. They're [encrypted end to end](docs/encryption.md), and **no cryptographer has reviewed that**. An AI
> model has reviewed and fuzzed the server, and no person from outside has. [Security](docs/SECURITY.md) says what that
> leaves open.

Your app decides who may join a call. Artery does the rest: each person sends their voice, camera and screen once, and
Artery passes them on to everybody else, in the size each one needs.

Adding calls to an app takes three steps:

1. **Run Artery**, and give it a key for your app.
2. **On your server, sign a pass** for someone to join a call. It's an ordinary JWT, so it takes a few lines in any
   language, and no request to Artery.
3. **In the browser, join with it:**

```js
import { join } from "https://calls.example.com/artery.js";

const call = await join(pass);
call.addEventListener("track", ({ detail }) => tiles.append(detail.element));
await call.voice.on();
```

The [documentation](docs/README.md) has the rest, from [getting started](docs/getting-started.md) to
[hosting it](docs/hosting.md).

## What it's for

Group calls in a chat, a support line, a class, a watch party, voice in a game: whatever has people who should hear and
see each other. Calls are for small groups, up to about 25 people. It isn't for broadcasting to thousands, and it isn't
a meeting product: it has no pages, accounts or calendar, since those are your app's.

**Artery isn't meant to be able to listen in.** Calls are encrypted end to end, with post-quantum keys, so that one recorded
today should stay closed to a quantum computer later. No cryptographer has reviewed that, nor anyone independent the
post-quantum code it uses. [Encryption](docs/encryption.md) says how it works, and what your app has to do so that nobody in between goes unnoticed.

It passes media on without mixing or re-encoding it, so it needs little CPU.

## What it needs

- **One container**, with no database.
- **HTTPS** in front, for the API and the browser's connection.
- **A UDP port that everyone in a call can reach:** on the internet, or on a private network such as Tailscale that
  they're all on.
- **Upload bandwidth**, which is the real cost. Estimates for a call of five, worked out from published figures for a
  similar service:

| | The server sends about |
|---|---|
| Voices only | 1 Mbps |
| Everyone's camera in HD | 32 Mbps |

## The plan

| | |
|---|---|
| A trial of [blood-webrtc](https://github.com/s4wave/blood-webrtc), a young port of Go's Pion | [done](docs/TRIAL.md) |
| Calls: passes, several people, joining, leaving and reconnecting, `artery.js` | built |
| For your server: the HTTP API, webhooks and metrics | built |
| Cameras and shared screens, each sent in two sizes | built |
| End-to-end encryption, post-quantum from the start, and safety codes | built, not reviewed |
| A review of the server, with fuzzing | done by an AI model, not by a person |
| Ready for others: a review of the server by a person, one of the encryption by a cryptographer, a release | to do |

[Blood Diamond](https://github.com/arenzana/blooddiamond), a team chat, will be the first app to use it. It's written
in [Blood](https://blood-lang.org).

## Working on it

`./test.sh` runs the fast tests, and `./test.sh all` the slow ones too. `AGENTS.md` has what you need for them.

## Security

An AI model reviewed the server and fuzzed it, and what it found was fixed or written down. No person from outside has
reviewed it, and no cryptographer the encryption. What it's built on, what nobody has audited, and its known weaknesses
are in [docs/SECURITY.md](docs/SECURITY.md). Read that and [hosting](docs/hosting.md) before you put it on the internet.
