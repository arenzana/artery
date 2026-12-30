# How it works

> A design, not yet built.

```mermaid
sequenceDiagram
    participant B as Maya's browser
    participant Y as Your server
    participant A as Artery
    participant O as Everyone else
    B->>Y: May I join the kitchen?
    Y-->>B: A pass, signed
    B->>A: The pass, over a WebSocket
    A-->>B: Who's here, and how to connect
    B->>A: Voice and camera, once
    A->>O: A copy to each of them
    A-->>Y: person.joined (webhook)
```

## Why a server in the middle

In a call of five without one, everybody would send their camera four times. Home connections upload slowly, so that
falls apart quickly. With Artery, each person sends once, and the server does the copying. Servers like it are called
SFUs, selective forwarding units.

**Selective** is the useful part. A browser sends its camera in two or three sizes at once, and Artery picks one for
each viewer: large for whoever fills the screen, small for a row of faces, none for someone scrolled out of sight. When
a connection struggles, it drops to a smaller size and leaves the voice alone.

It never opens up the sound or picture, and [can't](encryption.md). That's why it needs little CPU, and why quality doesn't suffer.

## Two connections

- **A WebSocket** over HTTPS for talk about the call: who's here, who's muted, what to send. It goes through your
  proxy.
- **UDP** for sound and pictures, straight to Artery on one port. It doesn't go through your proxy, because proxies for
  web pages don't carry it.

When calls connect but nobody hears anything, the second one is almost always why. [Host it](hosting.md) covers that.

## Who's trusted with what

| | Can | Can't |
|---|---|---|
| **Your server** | let anyone into its calls, change what they may do, put them out | touch another app's calls |
| **A browser with a pass** | join that call as that person, and do what the pass says | change its own pass, or join another call |
| **Artery** | see who's in a call, and how much each one sends | hear or see any of it, while end-to-end encryption is on |
| **The network between** | see that a call is happening, and its size | hear or see any of it |

Media is encrypted twice: end to end between the people in the call, and again between each browser and Artery (DTLS and
SRTP, as WebRTC requires). [End-to-end encryption](encryption.md) has the details and the limits.

## When things go wrong

- **Someone's network drops:** their browser reconnects by itself. The others don't see them leave unless it takes more
  than 15 seconds.
- **Artery restarts:** every call stops for a moment, and browsers join again with a fresh pass from `renew`. Nothing
  is lost, since nothing was kept.
- **Your server is down:** calls that are going on carry on. Nobody new can get a pass.
