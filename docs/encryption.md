# End-to-end encryption

> **No cryptographer has reviewed this.** It's built, tested, and on unless an app turns it off, but tests can't show that a
> design is sound. Don't promise your people more than that.

Voices, cameras and screens are encrypted in the browser of whoever sends them, and opened only in the browsers of the people
in the call. Artery passes on what it can't read.

It's **post-quantum** in what it keeps secret: a call recorded today should stay closed to somebody with a quantum computer
later. That's the threat that matters now, since recording is cheap and patience is free.

## Keys to each person, and not MLS

MLS ([RFC 9420](https://www.rfc-editor.org/rfc/rfc9420)) is the standard for groups. We looked at it first, in December 2026,
and chose to send each person a key instead:

- **MLS's post-quantum suites aren't a standard yet.** [Their draft](https://datatracker.ietf.org/doc/draft-ietf-mls-pq-ciphersuites/)
  is before the IESG, with an objection open.
- **It would put more unreviewed code in the browser.** The MLS library we found for JavaScript says that it hasn't had a
  formal security audit, and MLS is far larger than what's here.
- **Its strength is large groups.** Calls have 25 people unless you say otherwise, and 100 at most.
- **It needs everybody to agree on the order of changes**, so Artery would have to decide it, and browsers to recover when it's lost.

MLS would give two things that this doesn't: a list of members that everybody has proof of, and recovery after somebody's keys
were stolen. Frames would stay as they are, so it can take this one's place later. Whoever reviews this should be asked whether
it ought to.

## How

1. **On joining, each browser makes keys** for that call alone, and loses them when the page closes. One receives: X-Wing, which
   is X25519, trusted for years, together with ML-KEM-768 (FIPS 203), which quantum computers aren't known to break. Both have to fall
   before the call does. The other signs, with Ed25519.
2. **Their hash is the person's identity** in the call. It covers the app, the call, the person and both public keys, and
   is signed, so that keys can't be mixed or moved to another person or call.
3. **Each device makes a random key for what it sends**, and locks it for each of the others with HPKE
   ([RFC 9180](https://www.rfc-editor.org/rfc/rfc9180), base mode, HKDF-SHA256 and AES-256-GCM). It signs the box, since a locked
   box alone doesn't say who locked it. The lock and the signature cover sender, receiver and the key's number.
4. **Every frame is encrypted** with AES-256-GCM, in the format of SFrame ([RFC 9605](https://www.rfc-editor.org/rfc/rfc9605),
   suite 5). Of a picture, the first 3 bytes stay readable, or 10 when it's a whole one, since browsers need them to cut VP8 into
   packets. They say its size and whether it's whole. They can't be changed.
5. **When anybody joins or leaves**, everyone makes a new key. Whoever joins can't open what was said before, and whoever has left
   can't open what comes after.

What isn't as it should be is dropped: a frame that was changed, one that came before, one for another person or kind, and one without a
key. Nothing is ever sent or played as it was.

**A key and a number are never used twice.** Voice, camera, screen and its sound each have a key of their own, made from the
person's, and count their frames from zero. A new key begins after every change, after every new connection, and when the page
is loaded again.

**A new key takes a moment.** It's made at once, which takes a few milliseconds for each person, and at most ten are begun in a
second. It's used 0.1 seconds after Artery says that it was passed on, or after 2 seconds if Artery says nothing. Until then,
somebody who has just left could still open what's sent, if Artery gave it to them. When several leave one after another, each has
a key of their own to end that, and none waits for the one before. The key before opens frames that were on their way for 10
seconds more.

The ordinary encryption between each browser and Artery stays, around all of this.

## Knowing it's really them

Encryption is no use if Artery hands you its own keys in place of Maya's. Artery also has your app's secret, since passes
are signed with a shared one, so **a pass proves nothing against Artery**. It could make one, and add somebody to a
call. Two things stop that:

### A safety code

`call.safetyCode` is sixty digits, worked out from everybody's keys:

```text
48213 90377 15502 66481 03925 71846 29013 58874 40662 17395 82250 94101
```

If two people read out the same ones, nobody is in between. It changes whenever somebody joins or leaves, and the
`safety-code` event says so. It's that long because whoever sits in between could otherwise try keys until both codes match.

### Your server vouches for keys

Then people have to trust your server, and not Artery, and nobody has to read anything out. Give `join` your server's public
key, and a way to ask it:

```js
const call = await join(pass, {
  vouch: {
    keys: [{ kty: "OKP", crv: "Ed25519", x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo" }],
    ask: async (identity) => (await fetch("/vouch", { method: "POST", body: identity })).text(),
  },
});
```

Your server signs a JWT with EdDSA ([RFC 8037](https://www.rfc-editor.org/rfc/rfc8037)), once it knows who's asking and that they
may be in that call:

```js
import { createPrivateKey, sign } from "node:crypto";

export function vouch({ app, call, person, identity, privateKey }) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { iss: app, call, sub: person, keys: identity, exp: Math.floor(Date.now() / 1000) + 24 * 3600 };
  const body = `${part({ alg: "EdDSA", typ: "JWT" })}.${part(claims)}`;
  return `${body}.${sign(null, Buffer.from(body), createPrivateKey(privateKey)).toString("base64url")}`;
}
```

- **Take `call` and `person` from your own session**, never from what the browser sent.
- **Artery must never have that private key**, and the public one has to come with your page, not from Artery.
- **`exp` has to be later than the call can last**, as those who join look at the tokens of those who are there. The keys in it are gone
  when the page closes.
- **Everyone in the call needs it.** Whoever isn't vouched for is turned away: they're in `call.refused`, with a `refused` event, and not in
  `people`. They get no keys and aren't played. Show them, since somebody is there who shouldn't be.

With neither, this protects from somebody who only listens or keeps recordings, but **not from an Artery that has been taken over
and lies about keys**. Your page should show the code, at least.

## What it won't do

- **Hide who's in a call from Artery**, nor from what address, when, for how long, and how much each one sends. A silent person
  sends less than a talking one. Names and `data` are in the pass, so it sees those too.
- **Prove who among you sent a frame.** Somebody in the call who works together with Artery could speak as another
  (RFC 9605, 7.2).
- **Notice that Artery hides a leaver.** Artery says who's here. The code covers whose keys there are, but it can't say that
  somebody has gone.
- **Recover from stolen keys.** Whoever takes the keys out of somebody's page during a call can open what that person can, until
  they leave.
- **Sign against quantum computers.** Ed25519 could one day be forged by one. It would have to happen during the call, so
  recordings are safe from it.
- **Keep secrets from the page**, whose code can hear everything, or from people in the call, who can always record.

## For a cryptographer to settle

- Whether the pieces above are put together soundly, and whether MLS should take their place.
- Whether the safety code should be shorter, with everybody committing to their keys first
  ([RFC 6189](https://www.rfc-editor.org/rfc/rfc6189), 4.4.1.1), so that people do read it out.
- Whether the 0.1, 2 and 10 seconds around a new key are right.
- What an [ML-KEM in JavaScript](SECURITY.md#in-the-browser) that nobody independent has audited, and that doesn't claim to take the
  same time whatever the key, gives away. X25519 beside it is from an audited library, with the same limit on timing.

## What was tested

- **Published examples:** RFC 9605's for SFrame, those of X-Wing's and HPKE's drafts, and Wycheproof's for ML-KEM-768, the bad ones
  refused.
- **What Artery hands out**, recorded and played in Chromium, WebKit and Firefox, gave neither the tone nor the picture that was sent.
  The same recorder hears and sees a call without the encryption.
- **An Artery that swaps keys** gives another safety code, and is refused where keys are vouched for.
- **Coming late and leaving**, changed, repeated and reordered frames, boxes for somebody else, and random bytes.

[The trial](TRIAL.md#encryption) has what it costs. `test/encryption.test.mjs` and `test/sealed.test.mjs` are the tests.

<a id="what-it-doesnt-hide"></a>

## Serve your own copy

If Artery serves `artery.js`, whoever runs Artery could change it, and the encryption with it. So serve your own copy, and tell it where
Artery is:

```js
import { join } from "/artery.js";

const call = await join(pass, { server: "https://calls.example.com" });
```

If it has to come from elsewhere, an `import` can't carry a hash itself, but an import map can. It has to come before
any module, and older browsers ignore its `integrity`:

```html
<script type="importmap">
  { "integrity": { "https://calls.example.com/artery.js": "sha384-…" } }
</script>
```

## Browsers

It needs `RTCRtpScriptTransform` and Ed25519 in the browser, which the engines of current Chrome, Safari and Firefox have, a page over HTTPS
or on `localhost`, and a worker. A page with a content security policy has to allow `worker-src blob:`.

**It never falls back quietly.** Where any of these is missing, `join` fails with `encryption-unsupported` and says what, before it
connects.

## Turning it off

```js
await join(pass, { encryption: "transport" });
```

Then Artery can hear and see the call, as most call servers can. It's the browser that says so, never the pass or the server, so
that nobody in between can turn it off. Everyone in a call has to have the same: whoever has the other is refused with
`other-encryption`.
