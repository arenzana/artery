# Sign a pass

A pass lets one person into one call. Your server signs it with your app's secret, and hands it to the browser that's
joining. Artery is never asked, so a pass costs nothing to make.

It's a JWT signed with HS256, so any JWT library makes one. Without a library:

**JavaScript**

```js
import { createHmac } from "node:crypto";

const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function signPass(claims, secret) {
  const body = `${part({ alg: "HS256", typ: "JWT" })}.${part(claims)}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}
```

**Python**

```python
import base64, hashlib, hmac, json

def _part(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()

def sign_pass(claims: dict, secret: str) -> str:
    pieces = ({"alg": "HS256", "typ": "JWT"}, claims)
    body = ".".join(_part(json.dumps(p, separators=(",", ":")).encode()) for p in pieces)
    return body + "." + _part(hmac.new(secret.encode(), body.encode(), hashlib.sha256).digest())
```

**Go**

```go
func SignPass(claims map[string]any, secret string) (string, error) {
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	part := base64.RawURLEncoding.EncodeToString
	body := part([]byte(`{"alg":"HS256","typ":"JWT"}`)) + "." + part(payload)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(body))
	return body + "." + part(mac.Sum(nil)), nil
}
```

## What goes in

```js
signPass({
  iss: "demo",                                   // your app's key
  call: "kitchen",                               // up to 128 characters, without / or \
  sub: user.id,                                  // who they are, to your app
  name: user.name,                               // what the others see
  can: ["hear", "voice", "camera", "screen"],
  iat: Math.floor(Date.now() / 1000),            // now, in whole seconds
  exp: Math.floor(Date.now() / 1000) + 300,      // five minutes to get in
}, secret);
```

The [reference](api.md#the-pass) has every field and its limits.

## Getting it right

- **Check who's asking first.** A pass is the only thing between a stranger and the call. Sign one only for somebody
  signed in to your app who may be in that call.
- **Keep the secret on your server.** Whoever has it can join anything. Never put it in a page or a mobile app.
- **Take `sub` from the session**, never from the request. Otherwise people can join as each other.
- **Keep them short-lived**, a few minutes. A pass is for getting in; an expired one doesn't end a call. Until then it can
  be used again, by whoever has it.
- **Make the secret long and random**, such as `openssl rand -hex 32`. Whoever has one pass can try secrets against it
  at leisure.
- **Don't put passes in addresses**, where logs and browser histories keep them.
- **Changing the secret:** an app can have two for a while. Add the new one, sign with it, then take the old one out. In Artery's settings, the new one is
  `secret` and the old one is `oldSecret`.
