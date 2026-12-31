# Security

> **Not ready for the internet.** Nobody but its makers has reviewed Artery, it's in a language that's before its first
> release, and it stands on a young library.

## Who can do what

- **Artery can hear and see every call**, until [end-to-end encryption](encryption.md) is built. So can whoever controls
  the machine it runs on.
- **Whoever has an app's secret** can join any of its calls as anyone, and end them. That includes Artery itself, which
  has to know the secret to check passes.
- **Whoever has a pass** is taken for its person until it expires. It isn't tied to a browser, and can be used again.
- **A stranger without a pass** can open a WebSocket for 10 seconds, and send datagrams that are thrown away without an
  answer. Artery answers only connection checks that carry a name it made up for somebody in a call.

One address can hold 100 WebSockets, and there can be 4096 in all. That needs a proxy that sets `X-Forwarded-For`, as
[hosting](hosting.md) has it, and it doesn't stop somebody with many addresses.

The TCP port for media takes 1024 connections. One that doesn't belong to somebody in a call within 10 seconds is closed, and
when 64 of those wait, a new one takes the place of the oldest. So a flood of strangers can keep out people who need TCP, but
not those who use UDP or are connected already. One person can have 4.

## What it's built on

Everything is pinned to a version or a commit. What Artery runs:

| | What for | Reviewed? |
|---|---|---|
| [Blood](https://blood-lang.org) 0.0.28, with its `http`, `crypto` and `tls` | the language, HTTP, WebSockets, JSON, and TLS for webhooks, through AWS-LC | before its first release |
| [blood-webrtc](https://github.com/s4wave/blood-webrtc) at `3b036b3`, MIT | ICE, DTLS, SRTP, RTP, SDP | not audited. About 48,000 lines, 95 commits |
| [blood-crypto](https://github.com/s4wave/blood-crypto) at `0116280`, MIT | wraps the libraries below | the wrapper isn't audited |
| OpenSSL 3 or later | DTLS and AES for media, and SHA-256 and HMAC where libsodium isn't there | yes, widely |
| libsodium | SHA-256, HMAC and random bytes, if it's installed. The container hasn't got it | yes, widely |

`artery.js` has no dependencies.

Only for building and testing: TypeScript, Playwright, and in Go, [Pion](https://github.com/pion/webrtc) with
[coder/websocket](https://github.com/coder/websocket). None of them is in what's shipped.

### What we found when we read them

We read the packages that we use, looking at what they may do, their C code, their build and how they treat bad packets.

- **They have no build scripts**, and the parts that handle packets ask for no files, network or processes.
- **blood-crypto opens the system's crypto libraries when it starts.** So whoever can put a file where the system looks for
  `libssl` or `libsodium` runs code in Artery, as with any program that uses them. Its C code checks its lengths, and
  we found nothing wrong in what we use.
- **It also has ML-KEM, ML-DSA and Keccak of its own**, written by hand and not audited. Artery uses none of them.
- **Parsers check lengths,** and lists have limits: 100 addresses for a connection, 1024 names in an offer.
- **The library's own retry timer for DTLS does nothing**, and OpenSSL's waits a second or more. Artery sends the last
  handshake packets again itself.
- **It stays with the first address that worked**, so somebody whose router gave them a new one heard nothing for half a
  minute. Artery shows it the new address as one that it prefers. The library still checks it first.
- **It puts header extensions in parts of an answer whose offer hadn't got them**, and Firefox refuses that. Artery takes them
  out.
- **It takes an offer with fewer sections than before**, which RFC 8829 doesn't allow. Artery refuses those.

## What's kept

- Names, ids and `data` are in memory for as long as somebody is in a call. Nothing is written to disk.
- The log says that Artery started or stopped, and that a webhook failed, by the app's key. It never says who was in a
  call.
- `/metrics` has no ids in it, and no password. Keep its port private.

## Known weaknesses

- **Any trap in the code ends every call**, since there's one process. The tests throw random and damaged bytes at whatever
  reads outside input, which lowers the risk and doesn't end it.
- **Putting somebody out is forgotten on a restart**, so their last pass works again until it expires.
- **Damage to a handshake can end it**, as anyone between a browser and Artery could do on purpose. DTLS doesn't protect most
  of its handshake. The browser tries again after 6 seconds.

## Telling us about a fault

There's no address for that yet. It needs one before a release.
