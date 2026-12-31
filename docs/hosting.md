# Host it

## What has to be open

| Port | For | Through a proxy? |
|---|---|---|
| 7880, TCP | the API, `artery.js` and the WebSocket | yes, with HTTPS |
| 7882, UDP | sound and pictures | no, straight to Artery |
| 7882, TCP | the same, for people whose network blocks UDP | no, straight to Artery |
| 7881, TCP | `/metrics` | keep it private: it listens on `127.0.0.1` unless `METRICS_ON` says otherwise |

Browsers give a page the microphone only over HTTPS, or on `localhost`. So a page on `http://192.168.1.10` can't make
calls, whatever Artery does.

## On the internet

Open 7882 in the firewall, for UDP and TCP, and in your router if the machine is behind one. Set `MEDIA_ADDRESSES` to the public
address: Artery sees only its own, which is no use to anyone outside. If the machine has IPv6 too, give both,
as `203.0.113.7,2001:db8::7`. On a machine without IPv6, Artery won't start with an IPv6 address.

Networks that block UDP often let only a few TCP ports out, and 443 is one that nearly all do. Your proxy has it already, and
the two can't share it, so this takes a second address on the machine:

1. Have your proxy listen on the first address only, as `listen 203.0.113.7:443 ssl;` in nginx or `bind 203.0.113.7` in Caddy.
   Most listen on every address unless they're told.
2. Give Artery the second, for all of its media. With `compose.yaml`, in a file `.env` beside it:

   ```sh
   MEDIA_ADDRESSES=203.0.113.8
   MEDIA_TCP_ON=203.0.113.8
   MEDIA_TCP_PORT=443
   ```

   `MEDIA_TCP_ON` is only `compose.yaml`'s: the address on which Docker publishes the TCP port. If the machine is behind a router
   that has the public addresses, it's the machine's own, and `MEDIA_ADDRESSES` stays the public one.
3. Open 443 over TCP on that address, and 7882 over UDP. 7882 over TCP isn't used any more.

Artery needs no more rights for it in Docker, which lets a container without root listen there. Outside Docker, Linux keeps ports
below 1024 for root, so give the program `CAP_NET_BIND_SERVICE`.

**Caddy**

```caddyfile
calls.example.com {
	reverse_proxy 127.0.0.1:7880
}
```

Caddy says by itself who each request is from, in `X-Forwarded-For`. Artery needs that to limit how many connections one
address can hold. The port has to be out of reach but through the proxy, or anyone could write that header themselves.
Outside Docker, `LISTEN_ON=127.0.0.1` sees to that. The proxy has to write the address into one header, after what was
there: Artery reads the first `X-Forwarded-For` and takes the last address in it. Those that it can't read share one
limit.

**nginx**

```nginx
# Outside `server`. Artery has the same limit, but these connections never get to it.
limit_conn_zone $binary_remote_addr zone=artery:10m;
```

```nginx
location / {
    limit_conn artery 100;
    proxy_pass http://127.0.0.1:7880;
    proxy_http_version 1.1;
    proxy_set_header Host       $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Upgrade    $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 120s;
}
```

**Your own pages**, if they have a content security policy, need `worker-src blob:` for the [encryption](encryption.md#browsers), and Artery's address in
`connect-src`, as `wss://`.

## On a private network, such as Tailscale

Everyone in the call has to be on it. Set `MEDIA_ADDRESSES` to the machine's address there, and nothing needs opening to
the internet. For HTTPS, `tailscale serve` can stand in for a proxy. Give both addresses, separated by a comma, if some
people come from outside.

## In Docker

- Publish the media port twice: `-p 7882:7882/udp -p 7882:7882/tcp`. Forgetting `/udp` is the commonest mistake, and with
  only TCP calls work, but worse.
- Use the same port inside and out, since Artery tells browsers which one to use. If you can't, put the outer one in
  `MEDIA_ADDRESSES`, as `203.0.113.7:9000`.
- Artery can't find out the machine's address from inside a container, so `MEDIA_ADDRESSES` is needed.
- `apps.json` has your apps' secrets in it, so only Artery should be able to read it. It's user 65532 in there:
  `sudo chown 65532 apps.json && sudo chmod 400 apps.json`.
- `/metrics` needs `-e METRICS_ON=0.0.0.0` to be reached from outside the container. Publish it for the machine only, as
  `-p 127.0.0.1:7881:7881`.
- The repository's `compose.yaml` has all of this, and limits for memory, processes and open files. A call in which 25
  people all have their camera on can take 1 GB, and it allows 2.

### With the machine's own network

On some machines Docker makes no networks, as when it may not change the firewall. Then Artery can use the machine's.
Nothing is published any more, so it's Artery that has to keep the API and the counts to the machine. Put this in
`compose.override.yaml`, beside `compose.yaml`:

```yaml
services:
  artery:
    network_mode: host
    ports: !reset []
    environment:
      LISTEN_ON: 127.0.0.1
      METRICS_ON: 127.0.0.1
```

`docker compose config` shows what comes of the two, and `ss -lntu` afterwards what's open: 7880 and 7881 on `127.0.0.1`
only, and 7882 on every address, for UDP and TCP. **Without those two lines anyone can reach the API without your proxy,
and write any `X-Forwarded-For`.** 7882 has to be open in the machine's own firewall, since Docker doesn't open it now.
Media over TCP can't be on 443 in this way: ports below 1024 need rights that the container hasn't got, and it would
take that port on every address, your proxy's too. `!reset` needs Docker Compose 2.24 or later.

## Against floods

Artery throws away what isn't for a call in about 3 microseconds a datagram, and that doesn't keep anybody from joining.
But they still take time and bandwidth, and with Docker's own networks the system also remembers each address that sends
one (conntrack), until its table is full and the machine takes no new connections. A limit for each address, before any
of that, helps against whoever uses their own. Save this as `/etc/artery/flood.nft`:

```nft
table inet artery {}
delete table inet artery
table inet artery {
	set v4 { type ipv4_addr; flags dynamic, timeout; timeout 10s; size 65536; }
	set v6 { type ipv6_addr; flags dynamic, timeout; timeout 10s; size 65536; }
	chain media {
		type filter hook prerouting priority raw; policy accept;
		udp dport 7882 update @v4 { ip saddr limit rate over 10000/second burst 20000 packets } drop
		udp dport 7882 update @v6 { ip6 saddr & ffff:ffff:ffff:ffff:: limit rate over 10000/second burst 20000 packets } drop
	}
}
```

`sudo nft -f /etc/artery/flood.nft` puts it in place, or puts a new one in place of the old, and changes no other rules.
It's gone after a restart of the machine, so have a service of yours run that. One browser with a camera and a screen
sends at most about 1500 a second, so 10,000 leaves room for several behind one router. An office that shares one
address may need more.

**firewalld** has no limit for each address: that of its rich rules is for everybody together, so one stranger could use
it up for all. The table above works beside it, since each keeps to its own.

It doesn't help against forged addresses, nor when your connection itself is full. Only whoever brings you the internet
can do something about those.

## How much bandwidth

Everyone's stream goes to everyone else, so it grows with the square of the people. What the server **sends**,
estimated from about 55 kbps a voice and 1.6 Mbps an HD camera, both at most:

| People | Voices only | Every camera in HD |
|---|---|---|
| 3 | 0.3 Mbps | 10 Mbps |
| 5 | 1 Mbps | 32 Mbps |
| 10 | 5 Mbps | 149 Mbps |

Small pictures take at most 150 kbps each, so a grid of ten faces comes to about 19 Mbps. What the server receives is much
less: one stream from each person.

A home connection often uploads at 10 to 40 Mbps. That's plenty for voices, and tight for five cameras in HD.

## When nobody can hear anyone

Work down the list. The first two are the usual ones.

1. **People join, see each other's names, and hear nothing.** UDP isn't getting through. Check the firewall, the router,
   and `/udp` in Docker.
2. **It works on your network and not outside it.** `MEDIA_ADDRESSES` is missing, or has the private address.
3. **One person can't connect, and everyone else can.** Their network blocks UDP, as some offices and hotels do, and
   7882 over TCP isn't open or doesn't get out either.
4. **It works in every browser but Firefox, on your own computer.** Firefox sends no media to `127.0.0.1`. Set
   `MEDIA_ADDRESSES` to the computer's address on your network.
5. **The browser never asks for the microphone.** The page isn't on HTTPS, or it was refused before: look in the site's
   settings.
5. **"The pass has expired"**, straight after signing. The clocks on your server and Artery differ.
6. **Voices break up.** Compare the bandwidth above with what your connection uploads, and look at lost packets in
   `/metrics`.

## Keeping it well

- **Updating:** a restart interrupts every call for a few seconds. Do it when `/metrics` says there are none. It also
  forgets who was put out, whose passes work again until they expire.
- **Backups:** `apps.json` is all there is.
- **Room:** one core does all the calls. On the Mac we [tried it on](TRIAL.md), that was enough for 120 to 135 people
  talking in calls of ten over loopback, and we expect about 60 over its network address. Linux may differ: measure
  yours. Memory goes with cameras: about 1.5 MB for each that somebody sees, however small. Whoever comes after that is
  refused as `busy`, and the rest don't notice.
- **Watching:** ask `/up` every minute. It checks that the media port is open here, not that the world can reach it.
