# API reference

> All of this is built. Calls are [encrypted end to end](encryption.md) unless you turn it off. **No cryptographer has reviewed
> that.**

It has three sides: the pass your server signs, the client in the browser, and the requests
your server can make. Most apps need only the first two. New here? [Get started](getting-started.md) instead.

## Words

- **App:** whoever uses this Artery. It has a key, which is public, and a secret. One Artery can serve several apps,
  which never see each other's calls, even when they have the same name.
- **Call:** people who hear and see each other. It has an id that your app makes up, begins when the first person
  joins and ends when the last one leaves. Nothing has to be created first.
- **Person:** someone in a call, by an id that your app makes up. The same id twice is the same person on two devices.
- **Track:** one thing a person sends: `voice`, `camera`, `screen` or `screen-sound`.

**Ids**, of calls and people, have 1 to 128 characters, as Unicode counts them. They can't hold a control character, `/`
or `\`, nor end in a dot or a space, since they go into addresses, where proxies change those.

## The pass

A JWT, signed by your server with your app's secret, HS256.

```json
{
  "iss": "app-key",
  "call": "kitchen",
  "sub": "user-42",
  "name": "Maya",
  "can": ["hear", "voice", "camera", "screen"],
  "iat": 1798669700,
  "exp": 1798670000
}
```

- **`iss`**, **`call`** and **`sub`** are required: your app's key, and the ids of the call and the person.
- **`iat`**, when it was signed, is required, since [what you say about somebody](#from-your-server) counts against the
  passes from before. It may be up to a minute ahead of Artery's clock.
- **`exp`** is required, at most 10 minutes after `iat`. It limits when the pass can be used to join, not how long the
  call lasts.
- **`can`** is what the person may do. Left out, it's all four. `["hear"]` alone is a listener, and `[]` can only be there.
- **`name`** is shown to the others, and is optional: 1 to 128 characters, none a control character. So is **`data`**, any
  JSON of up to 1024 bytes that they also see. **Everyone in the call can read both**, and your page has to treat them
  as text, never as HTML.
- **`until`**, optional, is when the person is put out of the call whatever happens.

Times are whole seconds since 1970. The whole pass has at most 8192 characters. Other claims are ignored, but a claim that's there twice
refuses it, and so does any algorithm but HS256, or a `crit` header.

**A pass can be used again until it expires**, as whoever holds it is taken for that person. That's how a reload works.
It's also why it has to be short-lived and kept out of addresses.

## In the browser

`artery.js` is one file with its types, and needs nothing else. Artery serves it at `/artery.js`, but [serve your own
copy](encryption.md#what-it-doesnt-hide) once real people use it.

| | |
|---|---|
| `join(pass, options)` | joins, and answers a `Call` |
| `call.voice`, `call.camera`, `call.screen` | each has `on(options)`, `off()`, `mute(muted = true)`, `muted` and `track`. `on` asks the browser for the device with your `options`, such as `deviceId`, or sends a `track` of your own. A mute is instant. Sharing a screen shares its sound too, if the browser gives it, and a mute silences both. `off` also counts while the browser is still asking: `on` then fails with `cancelled`, and lets go of what it's given |
| `call.people` | the others who are here, each with `id`, `name`, `data`, `tracks` and `speaking` |
| `call.can` | what you may do now |
| `call.safetyCode` | sixty digits, the same for everybody if [nobody is in between](encryption.md#a-safety-code). `undefined` without encryption |
| `call.refused` | those here whose keys can't be trusted, each with `id`, `name` and `reason`: `unvouched`, `unproven`, `malformed` or `repeated` |
| `call.quality(person, "small" \| "large" \| "none")` | the size of their pictures to receive. Without it, or with `undefined`, the size of the element in your page decides, and a hidden one gets nothing |
| `call.play()` | plays the sound after a `silent` event |
| `call.leave()` | leaves, and lets go of the microphone, the camera and the screen |

The options of `join`:

| | |
|---|---|
| `encryption` | `"end-to-end"` unless you say `"transport"`, and then Artery can hear the call |
| `renew` | a function that gets a new pass, for coming back after a long time away. It throws if they may not |
| `server` | where Artery is, such as `"https://calls.example.com"`. Needed when `artery.js` comes from somewhere else |
| `vouch` | `keys`, your server's public ones, and `ask`, which gets its word for this browser's, if it [vouches for people's](encryption.md#your-server-vouches-for-keys) |

The call tells you of these events, with what's in brackets in `detail`. They wait until you have the call, so **add your listeners right after
`await join()`**. You're then told of whoever and whatever was already there as well, though `people` has them too:

| | |
|---|---|
| `join`, `leave` (`person`) | somebody came or went, on their first or last device |
| `track`, `untrack` (`person`, `track`, `element`) | something to hear or see. Sound plays by itself; put a picture's `element` in your page. It takes itself out |
| `mute` (`person`, `track`, `muted`) | |
| `speaking` (`person`, `speaking`) | worked out in this browser, from what it hears |
| `can` (`can`) | your server changed what you may do |
| `state` (`state`) | `connecting`, `connected`, `reconnecting` or `ended` |
| `silent` | the browser won't play sound until somebody presses something. Show a button that calls `call.play()` |
| `safety-code` (`safetyCode`) | it's another one, since somebody came or left |
| `refused` (`id`, `name`, `reason`) | somebody is here whose keys can't be trusted |
| `end` (`code`, `message`) | it's over for you, and why |

What goes wrong is an `ArteryError` with a `code`: `not-allowed`, `cancelled`, `nothing-found` and `ended` (the call is over) from `on`, `unreachable`,
`encryption-unsupported` and `bad-option` from `join`, `encryption-failed` in `end` if a new key couldn't be made or the encryption stopped working,
`failed` if the connection couldn't be changed, and the [refusals](PROTOCOL.md#refusals) of the server.

A dropped network reconnects by itself, and people in the call see no one leave for the first 15 seconds.

Under it is one WebSocket, `/v1/join`, whose first message is the pass, so that it never shows in a log's addresses.
[The protocol](PROTOCOL.md) has its messages, so that other clients can be made.

## From your server

With `Authorization: Bearer {secret}` and `/v1/apps/{key}` before each path. Escape ids, as `encodeURIComponent` does.

| Request | |
|---|---|
| `GET /calls` | `{"calls": [{"call", "began", "people"}]}`, with how many people are in each |
| `GET /calls/{call}` | `{"call", "began", "people": [{"person", "name", "device", "joined", "can", "tracks": [{"kind", "muted"}]}]}`, one for each device |
| `DELETE /calls/{call}` | ends it for everyone: 204. It begins again if somebody with a good pass joins |
| `PATCH /calls/{call}/people/{person}` | `{"can": [...]}` changes what they may do, at once, on all their devices, and answers the same |
| `DELETE /calls/{call}/people/{person}` | puts them out on all their devices, and refuses their passes, even if they aren't there: 204 |
| `DELETE /calls/{call}/people/{person}/ruling` | forgets what the two above said, so that their passes count as they're signed: 204, also if there was nothing |

**What `PATCH` and `DELETE` say about somebody wins over every pass signed before it**, and over those signed in the ten minutes
after, since the clock of the server that signed one may have been ahead. That's so even when `PATCH` answers 404, as they may
be on their way back.

**To let somebody back in**, forget what you said, and then sign them a new pass:

```js
await fetch(`${artery}/v1/apps/${key}/calls/${encodeURIComponent(call)}/people/${encodeURIComponent(person)}/ruling`, {
  method: "DELETE",
  headers: { Authorization: `Bearer ${secret}` },
});
```

Until it expires, a pass that they still have from before works again too. Without that request, a new pass works ten minutes later. To give rights back to somebody in the call, `PATCH`
again.

All of this is forgotten when Artery restarts, so **a pass of somebody you've just put out works again if Artery restarts within
its few minutes**.

A refusal is `{"error": "…", "code": "…"}`: words for a person, and a code that never changes.

| Status | Codes |
|---|---|
| 400 | `bad-call`, `bad-person`, `bad-rights` |
| 401 | `unauthorized` |
| 404 | `no-call`, `no-person`, `not-found` |
| 415 | `not-json` |
| 503 | `not-answering` |

A body of more than 4096 bytes is refused with 413, in words only.

## Webhooks

If an app has an address for them, Artery posts what happens there, signed as
[Standard Webhooks](https://www.standardwebhooks.com) says, with the event's id in `webhook-id`:

```json
{
  "type": "track.began",
  "timestamp": "2026-12-31T10:00:00.25Z",
  "data": { "call": "kitchen", "began": "2026-12-31T09:58:11.7Z", "count": 4, "person": "user-42", "track": "voice" }
}
```

The types are `call.began`, `call.ended`, `person.joined`, `person.left`, `track.began` and `track.ended`. `count` goes up
by one within each call, and `began` tells a call from an earlier one of the same id, as no two calls have the same. A person joins with their first
device and leaves with their last.

One that isn't answered with a 2xx within 5 seconds is sent again, up to 8 times over an hour. They wait in memory: **a
restart loses those that were waiting**, and calls it cut off get no `call.ended`. At most 1000 wait for an app. They're
for showing and keeping what happened; what's going on now is what `GET` says.

## Running it

| Setting | |
|---|---|
| `APPS_FILE` | required: a JSON file of the apps, as below |
| `MEDIA_ADDRESSES` | required: the addresses where browsers can reach the media port, with commas between them, up to 8. `203.0.113.7:9000` is for a port that has another number outside. IPv6 is `2001:db8::7`, or `[2001:db8::7]:9000` with a port |
| `PORT` | the TCP port for the API and browsers, 7880 unless you say otherwise |
| `METRICS_PORT` | the TCP port for `/metrics`, 7881 unless you say otherwise |
| `LISTEN_ON` | the IPv4 address of this machine that `PORT` listens on, and `0.0.0.0`, which is all of them, unless you say otherwise. `127.0.0.1` when your proxy is on the same machine and Artery isn't in a container, or has the machine's network |
| `METRICS_ON` | the same for `METRICS_PORT`, and `127.0.0.1` unless you say otherwise. In a container it has to be `0.0.0.0` to be reached from outside, as `compose.yaml` has it |
| `MEDIA_PORT` | the UDP port for everyone's media, 7882 unless you say otherwise |
| `MEDIA_TCP_PORT` | the TCP port for the media of those whose network blocks UDP. The same number as `MEDIA_PORT` unless you say otherwise, and `off` for none. A number of its own has to be the same outside |
| `CLIENT_FILE` | where `artery.js` is. The container has it already |

```json
{
  "apps": [
    {
      "key": "demo",
      "secret": "at least 32 characters",
      "oldSecret": "only while you're changing it",
      "webhook": { "url": "https://app.example.com/artery", "secret": "whsec_…" },
      "maxPeople": 25,
      "maxCalls": 50
    }
  ]
}
```

Only `key` and `secret` are required. A key has up to 64 letters, digits, `-` and `_`. `maxPeople` counts devices, and
can go to 100. A webhook's address is HTTPS, or HTTP on `localhost`; its secret is `whsec_` and 24 to 64 random bytes in
base64. A field that Artery doesn't know stops it from starting, so that a typing mistake isn't missed. It reads the file
only at the start.

`/up` answers 200 while calls are being served. `/metrics` counts calls, people, tracks, packets and bytes, and says how busy Artery is
(`artery_busy_thousandths`, where 750 is full), with no ids in
it, and answers only on a port of its own, without a password.

## Limits

| | |
|---|---|
| Devices of one person in a call | 4 |
| Time to show a pass, once connected | 10 seconds |
| Messages from one browser | 100 at once, then 20 a second |
| Length of a message | 256 KiB |
| What arrives at once in one browser, with `artery.js` | everything, if `maxPeople` is 32 or less. See below |
| WebSockets at once | 4096, and 100 from one address |
| New WebSockets that wait their turn | 256. One more is cut off, as when far more come at once than Artery can look at |
| How busy Artery may be before it lets nobody new in | three quarters of a processor core |

**In a large call** not everything can arrive at once, since Firefox takes 128 things in one connection. There's always room for
every voice, and the rest share what `maxPeople` leaves:

| `maxPeople` | Cameras | Screens | Their sound |
|---|---|---|---|
| up to 32 | all | all | all |
| 50 | all | 12 | 12 |
| 100 | 17 | 4 | 4 |

A camera or a screen that there's no room for has no `track` event, and isn't in `person.tracks`, until one that's there has ended.
The person and their voice are there all the same. Hidden pictures count too, so `quality` makes no room.

**When it's full**, `join` gets the refusal `busy`. That's before those in a call notice anything, as one processor core carries
every call. Somebody who turns their camera on later isn't refused, so many cameras at once can still take it past that.

**An address** is the last one in `X-Forwarded-For`, which your proxy has to set. Of IPv6, a whole /64 counts as one. Without
that header there's no limit for each address, only the one in all.

## Still to settle

- **Networks that only let HTTPS through.** Media over TCP isn't HTTPS, so a strict proxy stops it. That takes a relay
  (TURN) over TLS: [how it works](how-it-works.md#when-a-network-blocks-udp) says why there isn't one.
- **A connection that's too slow** isn't given smaller pictures by itself: only the size of the element and
  `quality` decide.
- **More than one server.** One is enough for what this is for.
- **Recording** isn't planned.
