# tuxpool

A country-selectable, rotating **residential proxy pool** over Tuxler, with a live
control cockpit.

One endpoint. Username/password in the proxy URL selects the country and the
rotation mode. The pool holds as many US exits as the relay will give us, at
depth 3, and the dashboard shows exactly what is alive, what died, what it cost,
and what is left.

- **Status:** pre-alpha. Measurements first, service second.
- **Design:** [`docs/adr/0001-tuxpool-over-tuxler.md`](docs/adr/0001-tuxpool-over-tuxler.md)
- **What we measured:** [`docs/measurements.md`](docs/measurements.md)
- **Single account, internal only.** Not a public proxy. No billing.

## Shape

```
consumer ──CONNECT──▶ edge relay (public addr) ──▶ tree pool (depth 3)
                                                      │
                                        root exit ──▶ child ──▶ grandchild
                                                      │
dashboard ◀── WebSocket ── Durable Object ◀──────────┘  (live state + control)
```

- **Edge relay** — the only thing with a public address. Terminates `CONNECT`,
  authenticates the key, leases an exit, pipes bytes, releases.
- **Tree pool** — one Tuxler session per tree node; a node's exit is the tunnel
  its children dial through. Leaves are leasable; parents are tunnels.
- **Durable Object** — the real-time hub. Sessions publish state and receive
  commands (`start`, `stop`, `rotate`, `drain`) as messages, not GitHub dispatches.
- **Cockpit** — `/proxies`. Live exits, per-country yield, change budget, per-key
  usage, start/stop/rotate.

## Commands

```bash
npm run probe:depth -- --depth 3 --branch 5   # build a tree, report the yield
npm run probe:us                              # US yield inside a child bucket
npm test                                      # protocol + tree tests
```

## Non-negotiables

- Never lease a parent exit; never report a dead exit as ready.
- Never spend a change without recording it against a bucket.
- Never hand out a duplicate IP; a "successful change" can return an IP you already hold.
- Pacing is a protocol requirement, not a nicety: the relay ignores a second change
  inside a few seconds.
