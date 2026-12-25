# ADR 0001: Tuxpool: a country-selectable rotating residential proxy pool over Tuxler

- **Status:** Accepted
- **Date:** 2026-12-02
- **Supersedes:** the "not an open proxy" stance in voni's
  `docs/tuxler-client-plan.md` §25-26, 76 and `docs/agents/email-pool.md` §834-836,
  **for this repo only**. voni's `/email` demo is unchanged and keeps its own copy
  of the client until this repo proves out.
- **Related:** voni `docs/adr/0015` (a public fan-out pool was retired for having no
  rate limit), `docs/adr/0016` (one session per live exit), `docs/adr/0017` (the
  pool is started and stopped explicitly).
- **Runtime note (2026-12-25):** The Cloudflare Worker and Durable Object described in
  this decision were removed after cutover. The Pool now runs on the self-hosted Node
  server (`src/node/server.ts`, `src/pool/core.ts`) with SQLite state and an in-process
  timer; Slots run in local Docker Runner containers by default, with the GitHub Actions
  launcher as an optional fallback. The original decision text is kept as history.

## Context

voni's Tuxler work passes its gate but cannot be observed. The operator's own words:
*"this passed something start and everything and I am in darkness."* Three separate
problems were tangled together:

1. **No real-time view.** The pool client lives on a GitHub runner's loopback.
   Production cannot reach it. The dashboard reads a 60-second-old stored report.
2. **The health report lies.** `exit.state` flips to `"dead"` only inside `close()`
   (`exit.ts:188,206-210`). Nothing probes the relay port. An exit whose session
   died still reports `ready: true`, is handed out, and fails at dial time.
3. **No measured supply.** Yield, churn, per-country supply and exit lifetime were
   never measured (`tuxler-client-plan.md:545-547`).

The operator wants a standalone product: one authenticated endpoint, pick a country,
rotate on demand, as many distinct residential IPs as Tuxler will provide.

## Measured facts (2026-12-02, live relay, single account)

| Fact | Value | How measured |
|---|---|---|
| Plan | **free**: `premium:0` | `--ban-check` login, `IP_SHARING_STATE` |
| Change budget | **10/day per bucket** | `LIMITS_INFO.ipLocationChangesLimit` |
| Location cap | **50**, and it does **not** multiply with depth | `LIMITS_INFO.ipLocationPoolLimit` in root *and* child |
| Bandwidth | unmetered (`-1`) | `LIMITS_INFO.bandwidthLimit` |
| Hosting ban | residential egress is `UNBANNED_IP_HOSTING`; GitHub-hosted runner egress is `BANNED_IP_HOSTING` and exit traffic is blocked | `--ban-check`, runner diagnostics 2026-12-17 |
| Handshake | 1.7–2.4 s | `--ban-check` |
| Change latency (success) | **202 ms – 1.3 s** | calibration runs |
| Change reliability | **one change, then the relay ignored the next** at 3 s spacing; answered both at 5 s spacing | `--quota-depth`, calibration |
| Bucket isolation | **real**: child bucket counted 0→4 while parent spent 1 | `--quota-depth` |
| Duplicate exits | a child "change" returned the **parent's own IP** | calibration |
| Country list | 111 ISO-2 codes + `any`; 1,805 cities; **city selection is premium-only** | extension bundle 3.1.26 |

## Decision

### 1. Standalone repo, one account, internal only
Its own control plane, its own database, its own dashboard (originally a Cloudflare
Worker and Durable Object, now the self-hosted Node server with SQLite). Nothing imports
from voni. Single Tuxler account. No billing, no public signup, no advertised endpoint.

### 2. Two acquisition paths, one exit record
- **Relay protocol (`serverN.ipsharkk.com:29990`)** for all depth ≥ 1 work, because a
  child session's *control channel* must itself be tunnelled through the parent exit.
  This is the measured path.
- **`api.tuxler.com/ext_api.php` (`GET_NEW_SERVER`)** for depth 0 and the country/city
  fast path: one call returns a ready remote SOCKS5 `host:port`, no tunnel and no XOR.
  This is what the shipped extension does when the native app is absent.

**Measured caveat (2026-12-02):** `ext_api` answers `PREMIUM_EXPIRED` for this account,
so it is unavailable until the subscription is renewed. The relay path still works on
the free tier. The API path stays in the design but is not the one to build on yet.

Both produce the same `Exit` record; downstream code does not know which was used.

### 3. Depth 3, branch factor 5 (configurable)
`1 root → 5 children → 25 grandchildren → 125 great-grandchildren`. Exits multiply by
**branching**, not by the change budget. `B + B² + B³` is a *rotation* budget
(1,110 free / 1,010,100 premium), not an exit count. Depth is configurable 0–3.

A parent is a tunnel and is **never leased**. Leaves are leasable. A dead node
rebuilds **its whole subtree**, because a killed parent orphans its descendants.

### 4. Hold until dead; refill on death
Nothing expires an exit on a timer. Leases are free; only changes cost. An exit is
retired when a liveness probe fails twice, and replaced with one change.

### 5. Pacing is protocol, not policy
Per-session change spacing ≥ 5 s (configurable), silence threshold 20 s, reconnect on
silence, and a change that gets no reply re-dials instead of waiting 30 s. The relay
demonstrably ignores a second immediate change.

### 6. Liveness is measured, never self-reported
A prober dials every held exit on an interval (default 30 s) through a neutral target.
Two consecutive failures = dead. `ready` in the dashboard means *proven to answer in
the last interval*, not *we have not closed it yet*.

### 7. Auth: username/password, one pair per key
`Proxy-Authorization: Basic base64(<username>:<password>)`, where the username encodes
the key, country and mode:

```
<key>-<country>[-<mode>]      voni-de           # sticky, default
                              voni-de-rot       # rotate this request
                              voni-us-sess42    # explicit sticky session
                              voni-any          # explicit escape hatch
```

Country is strict: no exit for the requested country → `502 no-exit-country-<cc>`,
never a silent substitution. `any` is the only way to accept anything.

### 8. The Pool server is the control plane, not `workflow_dispatch`
Runners hold an outbound WebSocket to the Pool server (originally a Durable Object).
State flows up; commands (`start`, `stop`, `rotate`, `drain`, `set-target`) flow down as
messages. This is what makes "true real-time" possible without a 30-second dispatch lag
or a 60-second stored report.

### 9. The public address is not the app
`voni.cc` is orange-clouded at Cloudflare, which never forwards `CONNECT` and only
proxies a fixed list of HTTP ports. The proxy endpoint therefore needs a DNS-only
(grey-clouded) name pointing at an always-on address. Runners cannot be that address.
Decision: a free-tier always-on host owns the public address and acts as a dumb relay;
runners continue to do all Tuxler work, preserving the "free" constraint.

### 10. Stop-loss is mandatory
The pool grows toward a target and stops when **any** of these trip:
`acquire success < 50% over 5 min`, `changes spent > 80% of budget`, or relay silence
across the tree. The cockpit shows *live now*, *distinct today*, *changes left today*.

## Consequences

**Good.** A real, measurable pool of up to ~125 US exits per root at depth 3; a
dashboard that cannot lie; rotation economics visible per key; a codebase that can be
reasoned about without a runner attached.

**Costs.** At depth 3 every request traverses three hops, so latency compounds
(depth 1 ≈ 2.1 s, depth 2 ≈ 3.2 s, depth 3 unmeasured). A 156-session tree on one
account risks `IP_NOT_CHANGED_MULTI_LOGIN`, which is unmeasured and is the first thing
the build test must hit. Parent death cascades and needs subtree rebuild.

**Risks we accept, explicitly.**
- Tuxler's terms may prohibit automated session farming; the account can be banned.
- GitHub's AUP licenses Actions for the repository's own build/test/deploy. Holding
  proxy sessions is outside that. The GitHub org can be banned.
- A leaked credential on a public endpoint becomes an open relay. Hence per-key pairs,
  caps, and a kill switch.

**Non-goals.** Public signup, billing, city selection (premium-gated), serving
inbound Tuxler peer traffic, reselling.

## Open questions

- **Is concurrency, not depth, the limiter?** Two-hop control works sequentially
  (§8). The earlier depth-2 run failed with four grandchildren spawned at once. The
  next tree run must be sequential and then ramp concurrency to find where it breaks.
- Does premium renewal unlock `ext_api`? It answers `PREMIUM_EXPIRED` today.
- Is the real branch factor 5? Untested; depth 2 has not held a node yet end-to-end.
- `BANNED_IP_HOSTING` from a GitHub runner (datacenter): confirmed 2026-12-17
  (docs/measurements.md §17); the runner now stops with `hosting-banned` and spends
  no change. GitHub-hosted egress cannot serve exits; use residential or self-hosted
  egress.
- `currentIPLocationPool` reported **148** against `ipLocationPoolLimit: 50`, so that
  field is not a held-exit cap. What it does cap is unknown.

