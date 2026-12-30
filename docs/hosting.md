# Host it

> A design, not yet built. Names and ports may still change.

## What has to be open

| Port | For | Through a proxy? |
|---|---|---|
| 7880, TCP | the API, `artery.js` and the WebSocket | yes, with HTTPS |
| 7882, UDP | sound and pictures | no, straight to Artery |
| 7881, TCP | `/metrics` | keep it private |

Browsers give a page the microphone only over HTTPS, or on `localhost`. So a page on `http://192.168.1.10` can't make
calls, whatever Artery does.

## On the internet

Open UDP 7882 in the firewall, and in your router if the machine is behind one. Set `MEDIA_ADDRESSES` to the public
address: Artery sees only its own, which is no use to anyone outside.

**Caddy**

```caddyfile
calls.example.com {
	reverse_proxy 127.0.0.1:7880
}
```

**nginx**

```nginx
location / {
    proxy_pass http://127.0.0.1:7880;
    proxy_http_version 1.1;
    proxy_set_header Host       $host;
    proxy_set_header Upgrade    $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 120s;
}
```

## On a private network, such as Tailscale

Everyone in the call has to be on it. Set `MEDIA_ADDRESSES` to the machine's address there, and nothing needs opening to
the internet. For HTTPS, `tailscale serve` can stand in for a proxy. Give both addresses, separated by a comma, if some
people come from outside.

## In Docker

- Publish UDP as well as TCP: `-p 7882:7882/udp`. Forgetting `/udp` is the commonest mistake.
- Use the same port inside and out, since Artery tells browsers which one to use.
- Artery can't find out the machine's address from inside a container, so `MEDIA_ADDRESSES` is needed.

## How much bandwidth

Everyone's stream goes to everyone else, so it grows with the square of the people. What the server **sends**,
estimated from about 55 kbps a voice and 1.6 Mbps an HD camera:

| People | Voices only | Every camera in HD |
|---|---|---|
| 3 | 0.3 Mbps | 10 Mbps |
| 5 | 1 Mbps | 32 Mbps |
| 10 | 5 Mbps | 145 Mbps |

Small pictures cost far less, so a grid of ten faces won't come near the last figure. What the server receives is much
less: one stream from each person.

A home connection often uploads at 10 to 40 Mbps. That's plenty for voices, and tight for five cameras in HD.

## When nobody can hear anyone

Work down the list. The first two are the usual ones.

1. **People join, see each other's names, and hear nothing.** UDP isn't getting through. Check the firewall, the router,
   and `/udp` in Docker.
2. **It works on your network and not outside it.** `MEDIA_ADDRESSES` is missing, or has the private address.
3. **One person can't connect, and everyone else can.** Their network blocks UDP, as some offices and hotels do. There's
   no way round that in the first version.
4. **The browser never asks for the microphone.** The page isn't on HTTPS, or it was refused before: look in the site's
   settings.
5. **"The pass has expired"**, straight after signing. The clocks on your server and Artery differ.
6. **Voices break up.** Compare the bandwidth above with what your connection uploads, and look at lost packets in
   `/metrics`.

## Keeping it well

- **Updating:** a restart interrupts every call for a moment. Do it when `/metrics` says there are none.
- **Backups:** `apps.json` is all there is.
- **Watching:** ask `/up` every minute. It checks that the media port is open here, not that the world can reach it.
