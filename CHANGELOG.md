# Changelog

What changed for people who run Artery or build on it. Versions are [semantic](https://semver.org): until 1.0, a new
middle number can need you to act, and its notes say so.

## 0.1.0 (unreleased)

- The first version with an image, for Intel/AMD and ARM: calls with voices, cameras and screens, encrypted end to end,
  with an HTTP API, webhooks and metrics.
- What one member may send has a budget, far above what browsers use, so that one alone can't take the server from
  everybody else: media, reports, wishes for whole pictures, streams and addresses. `artery_packets_over_budget_total`
  in `/metrics` counts what was dropped.
- Whoever hasn't shown a pass yet can send one message of 16 KiB, in one piece. Strangers' datagrams no longer make
  Artery look busy, which kept people from joining.
- The limit for each address counts one the same however a proxy writes it, and those it can't read share one.
- `LISTEN_ON` and `METRICS_ON` say which address of the machine the API and `/metrics` listen on. **To do:** `/metrics`
  is on `127.0.0.1` unless you set `METRICS_ON`. In a container of your own set it to `0.0.0.0`, as `compose.yaml` does.
- `compose.yaml` limits memory, processes and open files. **To do:** give `apps.json` to user 65532 with mode 400, as
  [hosting](docs/hosting.md#in-docker) has it. That page also has running with the machine's own network, and limits
  against floods.
- An AI model reviewed the server and fuzzed it. No person from outside has, and no cryptographer the encryption.
