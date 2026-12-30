# Artery

A call service that any app can use. Each person in a call sends their voice, camera and screen here once, and it
passes them on to the others.

Nothing is built yet. Read `README.md` for the plan, and `docs/` for the design, `docs/api.md` above all.

## Decisions already made

Don't undo these without asking the owner.

- **It's in Blood**, 0.0.28, not Go or Rust. The browser's client is TypeScript that apps add
  with one import; the only code of others in it is its reviewed post-quantum cryptography.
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
all pass before a piece is done.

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
