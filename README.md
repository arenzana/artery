<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-on-dark.svg">
    <img src="brand/logo.svg" width="220" alt="Artery">
  </picture>
</p>

<p align="center">Voice and video calls for any app, from one small server of your own.</p>

![A great tree whose red sap reaches seven treehouses, with someone talking in each](brand/treehouses.webp)

> **Nothing works yet.** This repository holds the design and the logo.

Your app decides who may join a call. Artery does the rest: each person sends their voice, camera and screen once, and
Artery passes them on to everybody else, in the size each one needs.

Adding calls to an app should take three steps:

1. **Run Artery**, and give it a key for your app.
2. **On your server, sign a pass** for someone to join a call. It's an ordinary JWT, so it takes a few lines in any
   language, and no request to Artery.
3. **In the browser, join with it:**

```js
import { join } from "https://calls.example.com/artery.js";

const call = await join(pass);
await call.voice.on();
call.addEventListener("track", ({ detail }) => tiles.append(detail.element));
```

That's the design. The [documentation](docs/README.md) has the rest, from [getting started](docs/getting-started.md) to
[hosting it](docs/hosting.md).

## What it's for

Group calls in a chat, a support line, a class, a watch party, voice in a game: whatever has people who should hear and
see each other. Calls are for small groups, up to about 25 people. It isn't for broadcasting to thousands, and it isn't
a meeting product: it has no pages, accounts or calendar, since those are your app's.

**Nobody in the middle can listen in, Artery included.** Calls are encrypted end to end between the people in them, with
post-quantum keys, so that one recorded today can't be opened by a quantum computer later. See
[encryption](docs/encryption.md).

It passes media on without mixing or re-encoding it, so it needs little CPU.

## What it will need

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

1. **A trial:** two browsers, voices only. It shows whether
   [blood-webrtc](https://github.com/s4wave/blood-webrtc), a young port of Go's Pion, builds and holds up with the
   official Blood release.
2. **Calls:** passes, several people, joining, leaving and reconnecting, and `artery.js`.
3. **End-to-end encryption**, post-quantum from the start, and safety codes.
4. **Cameras and shared screens**, each sent in several sizes.
5. **For your server:** the HTTP API, webhooks and metrics.
6. **Ready for others:** limits, a review of the server and one of the encryption by a cryptographer, a container, and an example app in one page.

[Blood Diamond](https://github.com/arenzana/blooddiamond), a team chat, will be the first app to use it. It's written
in [Blood](https://blood-lang.org).

## Security

Artery isn't ready to be put on a network, and its encryption is a design that nobody has reviewed. What that will hide,
and what it won't, is in [docs/encryption.md](docs/encryption.md).
