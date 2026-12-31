# Artery

A call service that any app can use. Each person in a call sends their voice, camera and screen here once, and it
passes them on to the others.

Calls, the HTTP API, webhooks, pictures in two sizes and end-to-end encryption are built. No cryptographer has reviewed the last, and
whatever says that it's there says that too. Read `docs/api.md` above all, `docs/PROTOCOL.md` for what goes over the WebSocket, and `docs/SECURITY.md` for what it stands on.

## Where things are

| Path | What it is |
|---|---|
| `server/src/main.blood` | The threads, and what each has |
| `server/src/passes/`, `protocol/`, `config/` | Reading what comes from outside. No state |
| `server/src/media/` | One browser's connection. The only place that touches the WebRTC library, but for `engine/` rewriting packets |
| `server/src/engine/` | The calls. `core.blood` has the rules and no sockets, so its tests run whole calls in memory. One thread owns it |
| `server/src/web/`, `post/` | The HTTP API, and webhooks |
| `client/src/artery.ts` | `artery.js`, in TypeScript. `node build.mjs` makes one file of it, with the worker inside |
| `client/src/frames.ts`, `keys.ts`, `xwing.ts` | The encryption, with nothing of a browser's page in it, so Node tests it. `worker.ts` runs it, `sealing.ts` asks it |
| `test/vectors/` | Published examples, with where each is from |
| `test/` | Tests with real browsers, bad networks, hostile input and load |

## Decisions already made

Don't undo these without asking the owner.

- **It's in Blood**, 0.0.28, not Go or Rust. The browser's client is TypeScript that apps add
  with one import. The only code of others that may be in it is reviewed cryptography, listed in
  `docs/SECURITY.md`. We never write our own. The owner accepted `@noble/post-quantum` as an exception on
  2026-12-31: nobody independent has audited it, but X25519 beside it is there in case it fails. No audit of
  `@hpke/core` was found either, and the owner hasn't decided on that one. A cryptographer reviews the design before
  1.0.0.
- **It belongs to no app.** Blood Diamond is its first user, and nothing here may know about it: no names, ideas or
  shortcuts of its own. What it needs, any app has to be able to use.
- **Easy to add to an app.** A signed pass and one import are enough for a call. Whatever makes that harder needs a very
  good reason.
- **Your app decides, Artery connects.** No accounts, no pages, no invitations.
- **Calls are encrypted end to end, with post-quantum keys**, unless the app turns it off in the browser. Nothing may
  need Artery to read media: no server-side speaking detection, no captions, no recording. It never falls back
  quietly. The protocol follows published standards, and isn't ours to improvise.
- **It only forwards.** No mixing, no re-encoding, no recording.
- **It keeps nothing on disk**, and its logs don't say who was in a call.
- **It stays small:** one process, one container, no database.

## Working on it

Models know little Blood. Before writing any, read `skills/blood/SKILL.md` and its `references/` in
[Blood's repository](https://github.com/anomalyco/blood) at tag `v0.0.28`. `blood check`, `blood test` and `blood lint`
all pass before a piece is done, and so does `./test.sh all`:

```sh
./test.sh        # the fast ones, about a minute
./test.sh all    # and real browsers, bad networks, hostile input, load and the container
./test.sh soak   # people coming and going for 12 minutes
```

They need Blood, Node 24, Go, OpenSSL 3, and Playwright's Chromium, WebKit and Firefox.

- **A trap ends the whole server**, and every call with it. Packets come from outside: never index them without
  checking, and give every parser a property test over random bytes.
- **Crypto** comes from audited code through its Blood wrapper, never from code of our own.
- **Test with real browsers.** That two of our own peers understand each other proves little.
- **The API is a promise.** Once there's a release, add to it and don't change what's there.
- Community packages are pinned to a commit and read through first.

## Contributing

1. Work on a branch, one change at a time, with its test.
2. Say plainly what you couldn't check.
3. Comments say why, where it isn't obvious. No TODOs: what's missing answers with an error that says so.
4. The documents are part of the work: a change to what Artery does changes them too, and code in them is run before
   it's committed. Once something is built, take the note off its page that says it isn't.
5. Commit messages say what changed and why, in the imperative, with no `Co-authored-by` lines.
6. Never commit a password, key or `.env`, nor real people's data.
