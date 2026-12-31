# Security

> **What was reviewed, and by whom.** An AI model reviewed the server and fuzzed it, in December 2026. What it found was
> fixed, or is [below](#known-weaknesses). No person from outside has reviewed the server, and **no cryptographer has
> reviewed the encryption**. It's in a language that's before its first release, and stands on a young library that
> nobody has audited. Put it on the internet knowing that, as [hosting](hosting.md) has it, and not where being
> overheard would do real harm.

## Who can do what

- **Artery can't hear or see a call** that's [encrypted end to end](encryption.md), unless it lies about people's keys and nobody
  looks. **No cryptographer has reviewed that encryption.** With `encryption: "transport"`, Artery and whoever controls its
  machine can hear and see everything.
- **Whoever has an app's secret** can join any of its calls as anyone, and end them. That includes Artery itself, which
  has to know the secret to check passes.
- **Whoever has a pass** is taken for its person until it expires. It isn't tied to a browser, and can be used again.
- **A stranger without a pass** can open a WebSocket for 10 seconds and send one message of 16 KiB, and send datagrams
  that are thrown away without an answer. Artery answers only connection checks that carry a name it made up for
  somebody in a call.

One address can hold 100 WebSockets, and there can be 4096 in all. That needs a proxy that sets `X-Forwarded-For`, as
[hosting](hosting.md) has it, and it doesn't stop somebody with many addresses. However the proxy writes an address, it
counts as the same one, and those that can't be read share one limit.

The TCP port for media takes 1024 connections. One that doesn't belong to somebody in a call within 10 seconds is closed, and
when 64 of those wait, a new one takes the place of the oldest. So a flood of strangers can keep out people who need TCP, but
not those who use UDP or are connected already. One person can have 4.

### What one member can take

One thread carries every call, so each connection has a budget, and what's over it is dropped before it's decrypted.
Browsers were measured with a camera and a screen of pure noise, in Chromium, WebKit and Firefox, with the limits of
`artery.js` and without them, and none had anything dropped:

| | At most | At once | The most a browser sent in a second |
|---|---|---|---|
| Packets of media | 2000 a second | 6000 | 1540 |
| Bytes of media | 2.5 MB a second | 7.5 MB | 1.8 MB |
| Reports, and packets they have sent again | 2000 a second | 10,000 | 65 reports |
| Wishes for a whole picture | 50 a second | 250 | not measured |
| Checks of the path, and handshakes | 100 a second | 500 | 10 |
| New streams (SSRCs), of media and of reports each | one in 5 seconds, 16,384 in all | 1024 | 9 in a whole call, for two people |
| New addresses that are answered | one in 5 seconds | 20 | not measured |

`/metrics` counts what was dropped, as `artery_packets_over_budget_total`. Time spent on that, and on strangers'
datagrams, isn't counted as being busy, so neither can keep people from joining.

## What it's built on

Everything is pinned to a version or a commit. What Artery runs:

| | What for | Reviewed? |
|---|---|---|
| [Blood](https://blood-lang.org) 0.0.28, with its `http`, `crypto` and `tls` | the language, HTTP, WebSockets, JSON, and TLS for webhooks, through AWS-LC | before its first release |
| [blood-webrtc](https://github.com/s4wave/blood-webrtc) at `3b036b3`, MIT | ICE, DTLS, SRTP, RTP, SDP | not audited. About 48,000 lines, 95 commits |
| [blood-crypto](https://github.com/s4wave/blood-crypto) at `0116280`, MIT | wraps the libraries below | the wrapper isn't audited |
| OpenSSL 3 or later | DTLS and AES for media, and SHA-256 and HMAC where libsodium isn't there | yes, widely |
| libsodium | SHA-256, HMAC and random bytes, if it's installed. The container hasn't got it | yes, widely |

### In the browser

`artery.js` has these inside it. Everything else that encrypts is the browser's own WebCrypto: AES-GCM, HKDF, SHA-2 and Ed25519.

| | What for | Reviewed? |
|---|---|---|
| [@noble/post-quantum](https://github.com/paulmillr/noble-post-quantum) 0.8.2, MIT | X-Wing: X25519 with ML-KEM-768 | **no**: "has not been independently audited yet", only by its author. It doesn't claim to take the same time whatever the key |
| [@noble/curves](https://github.com/paulmillr/noble-curves) 2.5.2, MIT | X25519 for it | audited in 2023 and 2024, at earlier versions |
| [@noble/hashes](https://github.com/paulmillr/noble-hashes) 2.5.1, MIT | SHA-3 for it | audited in 2022, at 1.0.0 |
| [@hpke/core](https://github.com/dajiaji/hpke-js) 1.11.0 with @hpke/common 1.14.0, MIT | HPKE | we found no audit |

A fault in ML-KEM alone wouldn't open a call, as X25519 is always combined with it. They're pinned by hash, and none runs anything when
it's installed. We looked through them for network requests, `eval` and code loaded later, and none of that is in what we ship. We
didn't check their mathematics beyond the [published examples](encryption.md#what-was-tested).

Only for building and testing: TypeScript, esbuild 0.28.2, Playwright, and in Go, [Pion](https://github.com/pion/webrtc) with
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

- **A flood can still fill your connection, or the machine.** Artery drops strangers' datagrams quickly, but with
  Docker's own networks the system remembers each sender (conntrack), and a full table keeps everybody out.
  [Hosting](hosting.md#against-floods) has a limit for each address, which forged addresses get past.
- **Several members together can still fill the thread.** One at the limit of their budget in a call of 25 costs more
  than half of it. Put them out: your app knows who they are.
- **Somebody in a call can have Artery knock on others' addresses.** It answers checks from wherever they say they come
  from, and checks in return, which is nine packets for one. That's for 20 addresses at once and then one every 5
  seconds, for each connection.
- **Whoever can forge the address that a member's media comes from,** as somebody on the same network can, may use up
  that member's budgets. Nothing forged is passed on, but the member's own may be dropped meanwhile. The others' isn't.
- **The first to join decides whether a call is encrypted.** Somebody with a pass who comes first without encryption
  keeps out those who ask for it, with `other-encryption`. It never makes them do without it.
- **A connection for media over TCP is taken for a member's by the name in its first check**, before the signature is
  looked at. Whoever learns that name, which stands in clear text on the network, can hold that member's four places and
  push their own connection out. They can't hear or say anything.
- **Any trap in the code ends every call**, since there's one process. The tests throw random and damaged bytes at whatever
  reads outside input, which lowers the risk and doesn't end it.
- **Putting somebody out is forgotten on a restart**, so their last pass works again until it expires.
- **Damage to a handshake can end it**, as anyone between a browser and Artery could do on purpose. DTLS doesn't protect most
  of its handshake. The browser tries again after 6 seconds.

## Telling us about a fault

There's no address for that yet. It needs one before a release.
