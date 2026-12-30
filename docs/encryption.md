# End-to-end encryption

> A design, not yet built, and not yet looked at by a cryptographer. It has to be before anyone relies on it.

Voices, cameras and screens are encrypted in the browser of whoever sends them, and opened only in the browsers of the
people in the call. Artery passes on what it can't read. It's on unless an app turns it off.

It's **post-quantum**: a call recorded today should stay closed to somebody with a quantum computer later. That's the
threat that matters now, since recording is cheap and patience is free.

## How

1. **On joining, each browser makes keys** for that call alone: X25519, which has been trusted for years, and
   ML-KEM-768 (FIPS 203), which quantum computers aren't known to break. They're combined as
   [X-Wing](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/) does, so both have to fall before the call
   does.
2. **Each person makes a random media key**, and sends it to everybody else, locked to each one's keys. Artery carries
   the locked copies.
3. **Every frame is encrypted** with AES-256-GCM, in the format of SFrame
   ([RFC 9605](https://www.rfc-editor.org/rfc/rfc9605)), before it leaves the browser. Symmetric encryption of that size
   needs nothing more against quantum computers.
4. **When anybody joins or leaves**, everyone makes a new media key. Whoever joins can't open what was said before, and
   whoever leaves can't open what comes after.

The ordinary encryption between each browser and Artery stays, around all of this.

## Knowing it's really them

Encryption is no use if Artery hands you its own keys in place of Maya's. Two things stop that:

- **A safety code.** Every browser works out the same short code from everybody's keys. If two people read out the same
  one, nobody is in between. It changes when somebody joins or leaves. `call.safetyCode` has it, to show in your page.
- **Your server can vouch for keys.** It signs each person's with a key of its own that Artery never has, and
  `artery.js` turns away whoever isn't vouched for. Then people have to trust your server, and not Artery.

With neither, it protects from somebody who only listens or keeps recordings, but not from an Artery that has been
taken over and lies about keys. Your page should show the code, at least.

The vouching signature is Ed25519, which a quantum computer could one day forge. It would have to do so during the
call, so recordings are safe from it. ML-DSA can take its place when browsers have it. The safety code doesn't depend
on either.

## What it doesn't hide

- **From Artery:** who is in a call, from what address, when, for how long, and how much each one sends. A silent person
  sends less than a talking one.
- **From the page:** the code that runs in it can hear everything. If Artery serves `artery.js`, whoever runs Artery
  could change it. So **serve your own copy**, and give it an `integrity` hash.
- **From people in the call**, who can always record.

## Browsers

- Encrypting media in the page (`RTCRtpScriptTransform`) works in the current versions of Chrome, Edge, Firefox and
  Safari, since October 2025.
- ML-KEM isn't in all of them, so `artery.js` brings its own. It will be a well-reviewed one, not ours, and it's to be
  chosen in the trial.
- **It never falls back quietly.** A browser that can't do this can't join, and is told why.

## Turning it off

```js
await join(pass, { encryption: "transport" });
```

Then Artery can hear and see the call, as most call servers can. It's the browser that says so, never the pass or the
server, so that nobody in between can turn it off. Everyone in a call has to have the same setting: whoever has the
other one can't join.

## Why not MLS?

MLS ([RFC 9420](https://www.rfc-editor.org/rfc/rfc9420)) is the standard for groups, and grows to thousands. Its
post-quantum version isn't finished, and calls here are of 25 people at most, where sending a key to each is simple and
quick. When it's settled, it may be the better choice, and the frames stay as they are.
