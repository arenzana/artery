# How it works

> The end-to-end encryption that this page speaks of [isn't built yet](encryption.md). Until it is, Artery could hear and
> see calls, though it never keeps or opens them.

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

**Selective** is the useful part. A browser sends its camera in two sizes at once, and Artery picks one for
each viewer: large for whoever fills the screen, small for a row of faces, none for someone scrolled out of sight. When
the sender's connection struggles, their browser leaves the large one out, and everybody gets the small one.

It never opens up the sound or picture. That's why it needs little CPU, and why quality doesn't suffer.

## Two connections

- **A WebSocket** over HTTPS for talk about the call: who's here, who's muted, what to send. It goes through your
  proxy.
- **UDP** for sound and pictures, straight to Artery on one port, or TCP where UDP is blocked. It doesn't go through your proxy, because proxies for
  web pages don't carry it.

When calls connect but nobody hears anything, the second one is almost always why. [Host it](hosting.md) covers that.

## When a network blocks UDP

The browser then sends the same packets over a TCP connection to the same port, each with its length in front (ICE-TCP, RFC
6544). It tries both at once and uses UDP if that gets through. Nobody has to choose anything. Over TCP a lost packet holds up
those behind it, so on a bad network it sounds worse.

**Why not a relay (TURN)?** A relay over TLS, on port 443, gets through more networks: those that let out nothing but HTTPS.
But it needs a second port 443, a certificate, passwords that expire, and a program that passes on whatever it's given, with
its own ways to be abused. ICE-TCP needs one open port, and Artery stays one program. Its media looks like nothing
special, so a firewall that only lets known protocols out will stop it. If that turns out to happen to people, a relay
can stand beside Artery without a change to it.

## When somebody's address changes

Routers and mobile networks give a browser another outside port when they please. The browser goes on as if nothing had
happened. Artery follows it to the new address, once a check from there that only that browser can sign has come, and the
old one is quiet. That takes about three seconds. Firefox doesn't say enough for that, so Artery asks it to connect
again, which takes about six.

## Who's trusted with what

| | Can | Can't |
|---|---|---|
| **Your server** | let anyone into its calls, change what they may do, put them out | touch another app's calls |
| **A browser with a pass** | join that call as that person, and do what the pass says | change its own pass, or join another call |
| **Artery** | see who's in a call, and how much each one sends. Hear and see it too, until end-to-end encryption is built | hear or see any of it, once end-to-end encryption is on |
| **The network between** | see that a call is happening, and its size | hear or see any of it |

Media is encrypted between each browser and Artery (DTLS and SRTP, as WebRTC requires), and is to be encrypted once more,
end to end between the people in the call. [End-to-end encryption](encryption.md) has the details and the limits.

## When things go wrong

- **Someone's network drops:** their browser reconnects by itself. The others don't see them leave unless it takes more
  than 15 seconds.
- **Artery restarts:** every call stops for a moment, and browsers join again by themselves, with a fresh pass from
  `renew` if theirs has expired. Whom you had put out and webhooks that were waiting are forgotten.
- **Your server is down:** calls that are going on carry on. Nobody new can get a pass.
