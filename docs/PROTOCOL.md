# The protocol

What a browser and Artery say to each other over `/v1/join`. `artery.js` speaks it for you; this is for whoever makes
another client. Each message is a JSON object in one WebSocket text message, with a `type`. **Ignore types and fields that
you don't know**, as more can be added.

## Getting in

The first message has to come within 10 seconds, and be one of these:

```json
{ "type": "join", "pass": "eyJ…", "keys": "1~…" }
{ "type": "resume", "token": "…" }
```

`keys` are your public ones if the call is [encrypted end to end](encryption.md), and it isn't if you leave them out. The first in a call decides
for everyone. Artery only passes them on.

It has to be one frame of 16 KiB at most, which the longest pass and keys fit in. Anything longer, or in pieces, is
closed with 1009. Once you're in, a message can have 256 KiB.

Both are answered with who's here, not counting you:

```json
{
  "type": "joined",
  "device": "Q7bF1VLT71Bi",
  "resume": "mzu2hF4WjeKporDX1ntPciufHDl00ga0",
  "can": ["hear", "voice"],
  "most": 25,
  "people": [
    { "device": "eoTX48bpa6RM", "id": "user-42", "name": "Maya", "data": { "avatar": "a.png" }, "keys": "1~…",
      "tracks": [{ "id": "k3VdP0sWq9aB", "kind": "voice", "muted": false }] }
  ]
}
```

Each device is an entry of its own. Two with the same `id` are one person. `name` and `data` are left out if the pass
had none.

**`most`** is how many devices the call can have, yours included. Keep room for that many voices.

**`resume`** gives back a place whose connection was lost, for 15 seconds. The token is a secret, and good only for that
place. If the old WebSocket is still there, it's closed with 4002. The media connection isn't touched, and goes on if its
network does. After the 15 seconds the refusal is `gone`: join again, with a new connection for media.

## Sending and receiving

There's one `RTCPeerConnection`. The browser always offers, and Artery only answers:

```json
{
  "type": "offer",
  "id": 3,
  "sdp": "v=0…",
  "sends": [{ "mid": "0", "track": "camera", "muted": false }],
  "wants": [{ "mid": "1", "track": "k3VdP0sWq9aB", "size": "small" }]
}
```

- **An offer says everything**, not only what changed. A track that's no longer in `sends` has ended, and one that's no
  longer in `wants` isn't sent to you.
- **`sends`** names the section of each thing you send: `voice`, `camera`, `screen` or `screen-sound`, one of each.
- **`wants`** names the section for each track you receive, each in one section only. An empty `track` is a section with nothing in it. When a track
  ends, use its section for the next one. `size` is `large` unless you say `small` or `none`. There can be 248
  of them, and Firefox bundles only 128 sections, those you send in included. Artery can't use one outside the bundle, and answers it
  as refused. A message has 256 KiB at most, so offer only the codecs below.
- **Sections stay** in every later offer, in the same order, as RFC 8829 has it. One that a camera was sent in stays
  `sendonly` while it's off, or Artery forgets its streams, which browsers name only when they start.
- **`id`** is any number of yours. The answer has the same one. Wait for it before you offer again.

```json
{ "type": "answer", "id": 3, "sdp": "v=0…", "tracks": { "camera": "9fKc2mQe1xZt" }, "refused": ["screen"] }
```

`tracks` has the ids that the others know your tracks by. `refused` has the kinds that you may not send.

**Media:** Opus, and VP8 with retransmissions. Everything goes over one ICE and DTLS connection
(`a=group:BUNDLE`, `a=rtcp-mux`). Artery's candidates are in the answer, for UDP and for TCP (RFC 6544, passive). It ignores yours, and learns your address from
your first checks. A picture can come in two sizes, as simulcast with the `rid`s `s` and `l`, or in one without a `rid`. If
the network changed, offer again with an ICE restart.

**Limits:** one connection may send 2000 packets and 2.5 MB of media a second, with three seconds' worth at once, and
2000 reports, where each packet that you ask for again counts as one. What's over that is dropped, not refused. Browsers
get nowhere near it. It may also name 1024 streams (SSRCs) at once and then one more every 5 seconds, and ask from 20
addresses and then from one more every 5 seconds.

## Keys

Artery reads none of what's here. It only sees to it that each one gets theirs.

```json
{ "type": "keys", "number": 4, "boxes": [{ "to": "eoTX48bpa6RM", "box": "…" }] }
```

Each device gets its own box, as `{"type": "key", "device": …, "number": 4, "box": …}` with the sender's device, and you get
`{"type": "keys-sent", "number": 4}`. A box to somebody who isn't there is dropped. The newest from each sender is given again after a `resume`.

All of these are base64url without padding, with `~` between them. `S(what, …)` is each of its parts after its length in 4 bytes, the first being
`artery {what} 1`. Numbers are written in digits, and text is UTF-8.

- **Identity:** SHA-256 of `S("identity", iss, call, sub, sign, kem)`, with the public keys of Ed25519 (32 bytes) and X-Wing (1216).
- **`keys`:** `1~{sign}~{kem}~{proof}~{voucher}`, where `proof` is the Ed25519 signature of `S("proof", identity)`, and `voucher` your app's JWT, which can be
  empty. At most 6144 characters.
- **`box`:** `{enc}~{ct}~{signature}`. HPKE (KEM 0x647a, KDF 1, AEAD 2, base mode) seals 32 random bytes, with
  `S("key", from, to, number)` as `info`, where `from` and `to` are identities. The signature is over `S("box", from, to, number, enc, ct)`. At most 2048 characters.
- **Numbers** go up from 1 for as long as you keep your identity. Refuse one that isn't higher than the last from the same identity.
- **Frames:** the readable bytes, then an SFrame of suite 5 with the box's 32 bytes as its base key, and the readable bytes as metadata. Its
  key number is `number * 4`, plus 0 for `voice`, 1 for `camera`, 2 for `screen` and 3 for `screen-sound`.
- **Safety code:** SHA-512 of `S("safety code", …)` with everybody's identities in base64url, yours too, sorted. Each 5 bytes, as a number modulo 100,000, are
  five digits, twelve times.

## The rest

You can send:

| | |
|---|---|
| `{"type": "mute", "track": id, "muted": true}` | Artery drops what comes in a muted track, but silence it in the browser as well |
| `{"type": "quality", "track": id, "size": "small"}` | `small`, `large` or `none`. The size changes at the next whole picture |
| `{"type": "ping"}` | answered with `{"type": "pong"}`. Browsers can't see WebSocket pings, so this is how a page notices a dead connection |
| `{"type": "leave"}` | leaves at once. So does closing with 1000 or 1001. Any other end has the 15 seconds |

You're told:

| | |
|---|---|
| `{"type": "join", "person": {…}}` | somebody came, on one device, as in `people` |
| `{"type": "leave", "device": id}` | |
| `{"type": "track", "device": id, "track": {"id", "kind", "muted"}}` | offer again to receive it |
| `{"type": "untrack", "device": id, "track": id}` | |
| `{"type": "mute", "device": id, "track": id, "muted": true}` | |
| `{"type": "can", "can": […]}` | what you may do from now on. What you no longer may has ended |
| `{"type": "restart"}` | what you send comes from another address than before, and Artery can't follow. Restart ICE and offer again |
| `{"type": "error", "code": …, "error": …}` | why it's closing |

## Refusals

An error is always the last message, and the WebSocket closes after it.

| Code | Close | |
|---|---|---|
| `pass-malformed` | 4000 | it isn't a JWT with HS256 |
| `pass-unsigned` | 4000 | the signature isn't right, or there's no such app |
| `pass-expired`, `pass-too-soon`, `pass-too-long` | 4000 | `exp` is past, `iat` is ahead, or they're more than 10 minutes apart |
| `pass-over` | 4000 | `until` is past |
| `pass-invalid` | 4000 | a field is missing or wrong. The words say which |
| `removed` | 4000, 4001 | they were put out during the call, or before, and [weren't let back in](api.md#from-your-server) |
| `other-encryption` | 4000 | the call is encrypted end to end and you aren't, or the other way round |
| `call-full`, `too-many-calls`, `too-many-devices` | 4000 | |
| `gone` | 4000 | the place to resume isn't there any more |
| `no-pass` | 4000 | the first message wasn't one, or none came in time |
| `bad-message`, `bad-offer` | 4000 | a fault of the client's. It's out of the call |
| `ended`, `over` | 4001 | the call was ended, or `until` came |
| `busy` | 1013 | Artery carries as much as it can, so it lets nobody new in. Those in a call aren't touched, and can `resume` |
| `too-many-connections` | 1013 | there are 100 WebSockets from this address, or 4096 in all |
| `too-fast`, `failed` | 1013 | try again later |

It also closes with 4002 when another connection resumed the place, with 1012 when Artery stops, and with 1002, 1003,
1007 or 1009 for frames that break the WebSocket's rules or are too long.
