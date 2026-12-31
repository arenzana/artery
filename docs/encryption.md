# End-to-end encryption

> **Not built.** Calls are encrypted between each browser and Artery, as WebRTC requires, and **Artery can hear and see
> them**. So `join` refuses unless you say `encryption: "transport"`, which accepts that. This page is the design. No
> cryptographer has looked at it, and one has to before it's built.

Voices, cameras and screens are to be encrypted in the browser of whoever sends them, and opened only in the browsers of
the people in the call. Artery then passes on what it can't read. It's on unless an app turns it off.

It's **post-quantum**: a call recorded today should stay closed to somebody with a quantum computer later. That's the
threat that matters now, since recording is cheap and patience is free.

## Why it isn't built yet

It needs ML-KEM in the browser, and **we found no implementation there that somebody independent has audited**:

- Browsers' own is an experiment in Chrome and Edge, and we found no sign of it in Firefox or Safari.
- [noble-post-quantum](https://github.com/paulmillr/noble-post-quantum), the most used in JavaScript, says that it "has
  not been independently audited yet".
- We found no reviewed WebAssembly build. The audits that others mention are their authors' own.

Writing one ourselves is out of the question. The choices are to wait, to pay for a review of one, or to accept one that
isn't reviewed. As it would always be combined with X25519, a fault in it alone wouldn't open a call to anyone today.

## How

1. **On joining, each browser makes keys** for that call alone: one to receive with, and one to sign with. The first is
   X-Wing: X25519, which has been trusted for years, together with ML-KEM-768 (FIPS 203), which quantum computers aren't
   known to break. Both have to fall before the call does. [X-Wing](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/)
   is still a draft, and one that the IETF doesn't endorse.
2. **Each person makes a random media key**, and sends it to everybody else, locked to each one's key with HPKE
   ([RFC 9180](https://www.rfc-editor.org/rfc/rfc9180)) and signed. The signature is needed because a locked box alone
   doesn't say who locked it: anyone, Artery included, could make one. It covers the call, the sender, the receiver and
   the key's number, so that a box can't be used again elsewhere.
3. **Every frame is encrypted** with AES-256-GCM, in the format of SFrame
   ([RFC 9605](https://www.rfc-editor.org/rfc/rfc9605), suite 5), before it leaves the browser. A few bytes at the start
   of a VP8 frame have to stay readable, since browsers need them to cut it into packets.
4. **When anybody joins or leaves**, everyone makes a new media key. Whoever joins can't open what was said before, and
   whoever leaves can't open what comes after.

Two rules follow from RFC 9605, and breaking either breaks the encryption:

- **A key and a counter are never used twice.** Each person has a key of their own, and each track and each of its sizes
  has a part of the counters to itself.
- **Whoever receives refuses a counter that's come before**, since SFrame doesn't, and Artery could play old frames
  again.

The ordinary encryption between each browser and Artery stays, around all of this.

## Knowing it's really them

Encryption is no use if Artery hands you its own keys in place of Maya's. Artery also has your app's secret, since passes
are signed with a shared one, so **a pass proves nothing against Artery**. It could make one, and add somebody to a
call. Two things are to stop that:

- **A safety code.** Every browser works out the same code from everybody's keys. If two people read out the same
  one, nobody is in between. It changes when somebody joins or leaves. `call.safetyCode` has it, to show in your page.
- **Your server can vouch for keys.** `artery.js` gives your server its public keys before joining, and gets back a JWT
  signed with EdDSA ([RFC 8037](https://www.rfc-editor.org/rfc/rfc8037)), by a key that Artery never has. It holds the
  call, the person, a hash of all their public keys, and when it expires. Whoever isn't vouched for is turned away. Then
  people have to trust your server, and not Artery.

With neither, it protects from somebody who only listens or keeps recordings, but not from an Artery that has been
taken over and lies about keys. Your page should show the code, at least.

The vouching signature is Ed25519, which a quantum computer could one day forge. It would have to do so during the
call, so recordings are safe from it. ML-DSA can take its place when browsers have it.

## For a cryptographer to settle

- **How long the code is.** A short one can be cheated: whoever sits between can try keys until both sides show the same
  code, which takes a million tries for six digits. Protocols with a short one have everybody commit to their keys before
  they show them ([RFC 6189](https://www.rfc-editor.org/rfc/rfc6189), 4.4.1.1). Without that, the code has to be long
  enough that nobody can search it, and then few people will read it out.
- **Leaving when Artery hides it.** Artery says who's here. One that's been taken over could keep quiet about a leaver, or
  add somebody that nobody hears. The code covers whose keys there are, so such a person changes it. But only if people
  look again.
- **When new keys begin,** as keys travel at different speeds, and somebody who lost their network has 15 seconds to
  return.
- **Whether each person's frames need a signature.** SFrame doesn't prove who among the call's people sent a frame (RFC
  9605, 7.2): anybody in it, together with Artery, could speak as another.

## What it won't hide

- **From Artery:** who is in a call, from what address, when, for how long, and how much each one sends. A silent person
  sends less than a talking one. Names and `data` are in the pass, so it sees those too.
- **From the page:** the code that runs in it can hear everything. See below.
- **From people in the call**, who can always record.

<a id="what-it-doesnt-hide"></a>

### Serve your own copy

If Artery serves `artery.js`, whoever runs Artery could change it. So serve your own copy, and tell it where Artery is:

```js
import { join } from "/artery.js";

const call = await join(pass, { server: "https://calls.example.com", encryption: "transport" });
```

If it has to come from elsewhere, an `import` can't carry a hash itself, but an import map can. It has to come before
any module, and older browsers ignore its `integrity`:

```html
<script type="importmap">
  { "integrity": { "https://calls.example.com/artery.js": "sha384-…" } }
</script>
```

## Browsers

- Encrypting media in the page (`RTCRtpScriptTransform`) works in the current versions of Chrome, Edge, Firefox and
  Safari, since October 2025. It runs in a worker, so a page with a content security policy will have to allow that.
- **It never falls back quietly.** A browser that can't do this won't join, and is told why.

## Turning it off

```js
await join(pass, { encryption: "transport" });
```

Then Artery can hear and see the call, as most call servers can. It's the browser that says so, never the pass or the
server, so that nobody in between can turn it off. Once the other is built, everyone in a call has to have the same
setting: whoever has the other one can't join.

## Why not MLS?

MLS ([RFC 9420](https://www.rfc-editor.org/rfc/rfc9420)) is the standard for groups, and grows to thousands. Its
post-quantum version isn't finished, and calls here are of 25 people at most, where sending a key to each is simple and
quick. It has settled much of the list above, though, so whoever reviews this should be asked whether it's the better
choice. The frames would stay as they are.
