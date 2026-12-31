# Guides

## Listeners who can't speak

Sign their pass with `can: ["hear"]`. To give somebody the floor later, change it from your server while they're in the
call:

```sh
curl -X PATCH "https://calls.example.com/v1/apps/demo/calls/town-hall/people/user-42" \
  -H "Authorization: Bearer $ARTERY_SECRET" -H "Content-Type: application/json" \
  -d '{"can": ["hear", "voice"]}'
```

Their browser hears of it at once, as a `can` event. Take a right away in the same manner, and what they were sending
stops.

## Put somebody out

`DELETE` the same address. They can't come back with a pass they already have. They can with a new one, so your server
has to stop signing them. It's by the second, so one signed in the same second as you put them out is refused too.

## Show who's in a call without joining it

Keep your own list, from webhooks: add on `person.joined`, take away on `person.left`, empty it on `call.ended`. When
your server starts, ask `GET /calls` once, since you may have missed some. Ask again now and then: if Artery restarts,
the calls it cut off never send `call.ended`.

Don't have every page ask Artery every few seconds. Your secret can't be in the page anyway.

## Check a webhook

Anybody can post to your address, so check that it came from Artery before you believe it. Webhooks are signed as
[Standard Webhooks](https://www.standardwebhooks.com) says, and there are libraries for most languages. Without one:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

/** `body` is the request's text exactly as it came, before any JSON.parse. */
export function isFromArtery(headers, body, secret, now = Date.now() / 1000) {
  const id = headers["webhook-id"];
  const time = headers["webhook-timestamp"];
  if (!id || !time || !(Math.abs(now - Number(time)) < 300)) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const right = createHmac("sha256", key).update(`${id}.${time}.${body}`).digest();
  return (headers["webhook-signature"] ?? "").split(" ").some((given) => {
    const [version, signature] = given.split(",");
    const sent = Buffer.from(signature ?? "", "base64");
    return version === "v1" && sent.length === right.length && timingSafeEqual(sent, right);
  });
}
```

Answer with a 2xx quickly, and do any slow work after. The same event can come twice, so remember the ids you've seen.
Two can also come out of order: `count` says which came first within a call.

## Keep a long call going

A pass is good for minutes, and a call can last hours. That's fine until somebody's laptop sleeps and has to join
again. Give `join` a way to get a new pass:

```js
const freshPass = async () => (await fetch("/pass", { method: "POST" })).text();
const call = await join(await freshPass(), { renew: freshPass });
```

If your server refuses, `renew` should throw. The call then ends for that person, which is right if they've been
removed since. If they may come back, your server [says so to Artery](api.md#from-your-server) before it signs.

## Good manners in the page

- **Ask for the microphone when somebody presses Join**, not when the page loads. Browsers remember a refusal.
- **Start with cameras off**, and let people see themselves before anyone else does.
- **Show who's speaking** with the `speaking` event, on something more than a colour.
- **Show the safety code**, or have your server [vouch for people's keys](encryption.md#knowing-its-really-them). Without either, nobody would notice
  somebody in between. Don't call the call secure: no cryptographer has reviewed the encryption.
- **Show who was refused.** Somebody in `call.refused` is there and can't be trusted.
- **Show names as text.** `textContent` does, and `innerHTML` lets anyone with a clever name into your page.
- **Have a button for sound.** Browsers can refuse to play any until somebody presses something. The `silent` event says
  so, and `call.play()` in the button's handler puts it right.
- **Say when you're reconnecting.** `state` tells you. Silence with no reason makes people hang up.
- **Turn things off on leaving.** `call.leave()` does, and the browser's recording light goes out.
