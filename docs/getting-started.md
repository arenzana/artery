# Getting started

> There's no image to pull yet, so the first step builds one from this repository. Calls aren't
> [encrypted end to end](encryption.md) yet either: Artery can hear them.

By the end you'll have a page where two people can talk. You need Docker, and Node for the example's server.

## 1. Run Artery

From this repository's folder:

```sh
docker build -t artery .
```

Then, in an empty folder of your own, make up a secret for your app and put it in `apps.json`:

```sh
cat > apps.json <<EOF
{ "apps": [{ "key": "demo", "secret": "$(openssl rand -hex 32)" }] }
EOF
docker run --rm -p 7880:7880 -p 7882:7882/udp -p 7882:7882/tcp \
  -v "$PWD/apps.json:/etc/artery/apps.json:ro" -e APPS_FILE=/etc/artery/apps.json \
  -e MEDIA_ADDRESSES=127.0.0.1 artery
```

`7880` is for your app and browsers, and `7882` is for sound and pictures. Firefox sends no media to `127.0.0.1`, so for
Firefox put your computer's address on your network in `MEDIA_ADDRESSES`.

## 2. Sign passes

Your server says who may join. This one lets anybody in, which is fine for a demo and nothing else. Save it as
`server.mjs` beside `apps.json`:

```js
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const { key, secret } = JSON.parse(readFileSync("apps.json", "utf8")).apps[0];
const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

function pass(call, person, name) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${part({ alg: "HS256", typ: "JWT" })}.${part({
    iss: key, call, sub: person, name, iat: now, exp: now + 300,
  })}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

createServer((request, response) => {
  if (request.url === "/pass") return response.end(pass("kitchen", randomUUID(), "Guest"));
  response.setHeader("Content-Type", "text/html");
  response.end(readFileSync("index.html"));
}).listen(3000, "127.0.0.1");
```

## 3. Join from a page

Save this as `index.html`:

```html
<!doctype html>
<title>Kitchen</title>
<button>Join</button>
<ul></ul>
<script type="module">
  import { join } from "http://localhost:7880/artery.js";

  document.querySelector("button").onclick = async () => {
    const pass = await (await fetch("/pass")).text();
    const call = await join(pass, { encryption: "transport" });
    call.addEventListener("track", ({ detail }) => document.body.append(detail.element));
    const list = () => {
      document.querySelector("ul").replaceChildren(
        ...call.people.map((person) => Object.assign(document.createElement("li"), { textContent: person.name })),
      );
    };
    call.addEventListener("join", list);
    call.addEventListener("leave", list);
    list();
    await call.voice.on();
  };
</script>
```

Run `node server.mjs`, open `http://localhost:3000` in two windows, and press Join in both. Use headphones, or they'll
hear each other and howl.

## Next

- Before real people use it, your server has to check who's asking before it signs. See [Sign a pass](passes.md).
- To let other computers in, it needs HTTPS and an address they can reach. See [Host it](hosting.md).
