# The protocol

What a browser and Artery say to each other over `/v1/join`. `artery.js` speaks it for you; this is for whoever makes
another client. Each message is a JSON object in one WebSocket text message, with a `type`. **Ignore types and fields that
you don't know**, as more can be added.

## Getting in

The first message has to come within 10 seconds, and be one of these:

```json
{ "type": "join", "pass": "eyJ…" }
{ "type": "resume", "token": "…" }
```

Both are answered with who's here, not counting you:

```json
{
  "type": "joined",
  "device": "Q7bF1VLT71Bi",
  "resume": "mzu2hF4WjeKporDX1ntPciufHDl00ga0",
  "can": ["hear", "voice"],
  "people": [
    { "device": "eoTX48bpa6RM", "id": "user-42", "name": "Maya", "data": { "avatar": "a.png" },
      "tracks": [{ "id": "k3VdP0sWq9aB", "kind": "voice", "muted": false }] }
  ]
}
```

Each device is an entry of its own. Two with the same `id` are one person. `name` and `data` are left out if the pass
had none.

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
- **`wants`** names the section for each track you receive. An empty `track` is a section with nothing in it. When a track
  ends, use its section for the next one. `size` is `large` unless you say `small` or `none`.
- **Sections stay** in every later offer, in the same order, as RFC 8829 has it.
- **`id`** is any number of yours. The answer has the same one. Wait for it before you offer again.

```json
{ "type": "answer", "id": 3, "sdp": "v=0…", "tracks": { "camera": "9fKc2mQe1xZt" }, "refused": ["screen"] }
```

`tracks` has the ids that the others know your tracks by. `refused` has the kinds that you may not send.

**Media:** Opus, and VP8 with retransmissions. Everything goes over one ICE and DTLS connection
(`a=group:BUNDLE`, `a=rtcp-mux`). Artery's candidates are in the answer, for UDP and for TCP (RFC 6544, passive). It ignores yours, and learns your address from
your first checks. A picture can come in two sizes, as simulcast with the `rid`s `s` and `l`, or in one without a `rid`. If
the network changed, offer again with an ICE restart.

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
| `removed` | 4000, 4001 | they were put out: on joining with a pass from before, or during the call |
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
