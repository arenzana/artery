# API reference

> A design, not yet built.

It has three sides: the pass your server signs, the client in the browser, and the requests
your server can make. Most apps need only the first two. New here? [Get started](getting-started.md) instead.

## Words

- **App:** whoever uses this Artery. It has a key, which is public, and a secret. One Artery can serve several apps,
  which never see each other's calls.
- **Call:** people who hear and see each other. It has an id that your app makes up, begins when the first person
  joins and ends when the last one leaves. Nothing has to be created first.
- **Person:** someone in a call, by an id that your app makes up. The same id twice is the same person on two devices.
- **Track:** one thing a person sends: `voice`, `camera`, `screen` or `screen-sound`.

## The pass

A JWT, signed by your server with your app's secret, HS256.

```json
{
  "iss": "app-key",
  "call": "kitchen",
  "sub": "user-42",
  "name": "Maya",
  "can": ["hear", "voice", "camera", "screen"],
  "exp": 1798670000
}
```

- **`iss`**, **`call`** and **`sub`** are required. `call` and `sub` are up to 128 characters.
- **`exp`** is required, at most 10 minutes ahead. It limits when the pass can be used to join, not how long the call
  lasts.
- **`can`** is what the person may do. Left out, it's all four. `["hear"]` alone is a listener.
- **`name`** is shown to the others, and is optional. So is **`data`**, up to 1 KB of your own that they also see.
- **`until`**, optional, is when the person is put out of the call whatever happens.

## In the browser

`artery.js` is one file with its types, and needs nothing else. Artery serves it, but [serve your own
copy](encryption.md#what-it-doesnt-hide) once real people use it.

| | |
|---|---|
| `join(pass, { renew, encryption, vouchedBy })` | joins, and answers a `Call`. `encryption` is `"end-to-end"` unless you say `"transport"`. `vouchedBy` is your server's public key, if it [vouches for people's](encryption.md#knowing-its-really-them). `renew` is a function that fetches a new pass, for reconnecting after a long time away |
| `call.voice`, `call.camera`, `call.screen` | each has `on(options)`, `off()` and `track`. A microphone also has `mute()`, which is instant |
| `call.people` | who's here, with their names and tracks |
| `call.quality(person, "small" \| "large" \| "none")` | the size of a camera to receive. Without it, the size of its element decides |
| `call.safetyCode` | the code that's the same for everybody if nobody is in between |
| `call.leave()` | |

It tells you of `join`, `leave`, `track`, `untrack`, `mute`, `can`, `code`, `speaking`, `state` and `end`. `state` is `connecting`,
`connected` or `reconnecting`. A dropped network reconnects by itself, and people in the call see no one leave for the
first 15 seconds.

Under it is one WebSocket, `/v1/join`, whose first message is the pass, so that it never shows in a log's addresses.
Its messages will be written down here, so that other clients can be made.

## From your server

With `Authorization: Bearer {secret}` and `/v1/apps/{key}` before each path.

| Request | |
|---|---|
| `GET /calls` | the calls going on, with how many are in each |
| `GET /calls/{call}` | who's in it, since when, and what they're sending. 404 if nobody is |
| `DELETE /calls/{call}` | ends it for everyone |
| `PATCH /calls/{call}/people/{person}` | `{"can": [...]}` changes what they may do, at once |
| `DELETE /calls/{call}/people/{person}` | puts them out, and refuses passes signed before now |

A refusal is `{"error": "…", "code": "…"}`: words for a person, and a code that never changes.

## Webhooks

If an app has an address for them, Artery posts `call.began`, `call.ended`, `person.joined`, `person.left`,
`track.began` and `track.ended`. Each has an `id`, a `time` and a `count` that goes up within its call, and is signed as
[Standard Webhooks](https://www.standardwebhooks.com) says. One that fails is tried again for an hour. They're for
showing and keeping what happened; what's going on now is what `GET` says.

## Running it

| Setting | |
|---|---|
| `APPS_FILE` | a JSON file of the apps, as below |
| `PUBLIC_ORIGIN` | the HTTPS address browsers use |
| `PORT` | the TCP port for the API and browsers, 7880 unless you say otherwise |
| `METRICS_PORT` | the TCP port for `/metrics`, 7881 unless you say otherwise |
| `MEDIA_PORT` | the UDP port for everyone's media, 7882 unless you say otherwise |
| `MEDIA_ADDRESSES` | the addresses where browsers can reach that port |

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

Only `key` and `secret` are required.

`/up` says whether it's working. `/metrics` counts calls, people, tracks, bytes and lost packets, with no ids in it,
and answers only on a port of its own.

## Still to settle

- **Networks that block UDP** need TCP or a relay (TURN). Not in the first version, unless the trial shows it's needed.
- **Vouching:** how a browser hands its public keys to your server, and the exact text that's signed.
- **More than one server.** One is enough for what this is for.
- **Recording** isn't planned.
