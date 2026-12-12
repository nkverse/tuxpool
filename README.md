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

- **Edge relay**: the only thing with a public address. Terminates `CONNECT`,
  authenticates the key, leases an exit, pipes bytes, releases.
- **Tree pool**: one Tuxler session per tree node; a node's exit is the tunnel
  its children dial through. Leaves are leasable; parents are tunnels.
- **Durable Object**: the real-time hub. Sessions publish state and receive
  commands (`start`, `stop`, `rotate`, `drain`) as messages, not GitHub dispatches.
- **Cockpit**: `/proxies`. Live exits, per-country yield, change budget, per-key
  usage, start/stop/rotate.

## Commands

```bash
npm run probe:depth -- --depth 1 --branch 5   # build a tree, report the yield
npm run probe:us                              # US yield inside a child bucket
npm run probe:ban                             # plan + hosting-ban check, 0 changes
npm test                                      # protocol + tree tests
```

## Checks and deploy

```bash
npm run lint                                 # typecheck, test-config typecheck, knip
npm test                                     # protocol + tree tests
npm run check:issues                         # validate .scratch ticket status lines
npm run e2e:browser                          # real browser cockpit scenario
npm run deploy                               # preflight, build, Astryx doctor, immediate wrangler update
npm run prod:check                           # read-only post-deploy schema and shape check
npm run worktree:new -- --ticket <name>      # isolated worktree under .worktrees/
```

`npm run deploy` forces `--durable-objects-code-update-mode immediate`, so a
deploy cannot leave the Durable Object on its previous class. `prod:check` reads
`TUXPOOL_POOL_URL` and `TUXPOOL_POOL_TOKEN` from the environment, or from a
repo-root `.env`, and never prints the token or cookie. It asserts the live
snapshot is schema 6, so an object still on old code fails the release gate
instead of passing. It exits non-zero with a named failed check. Run it after
`npm run deploy`; it does not deploy anything.

## Runner model

A **slot** is one GitHub runner with one egress IP, and therefore one `(account,
egress IP)` bucket.

1. The runner logs in and reads *its own* bucket state (`clientIp`, `changesUsed`).
   If the address already spent changes today, it recycles immediately; no ledger
   needed, the relay is the ledger.
2. Otherwise it buys `roots` root exits from that bucket, fans each into `branch`
   children (depth 1), and holds the forest.
3. When the hold ends or the bucket is spent, it exits without re-dispatching
   itself. The pool sees the socket close and its alarm starts the same slot
   again, so a new VM with a new address takes over.
4. The pool object's alarm is the sole scheduled dispatcher; it also replaces a
   slot that died without finishing. The `.github/workflows/supervisor.yml`
   script remains a manual-only safety net, with no schedule of its own.

Concurrency is grouped **per slot**, so every slot the pool config declares (one
by default) runs in parallel. The demo's
`group: tuxler-pool-${os}` allowed exactly one run per OS; that is the line this
model fixes.


## Pool Durable Object

Shared state and control live in one Durable Object (`tuxpool-edge`). It is the
single source of truth for exits; the old `pool-state` git branch is history now,
not an input.

- **Registry:** `POST /v1/register`, `/v1/heartbeat`, `/v1/prune`,
  `/v1/unregister`; `GET /v1/list` and `GET /v1/snapshot`. One object means the
  duplicate rule runs one-at-a-time, so there is no compare-and-swap and no lost
  update.
- **Control:** `POST /v1/command` with `{ action, slot, arg, params }`, plus
  `GET /v1/config` and `PUT /v1/config` for the slot inventory and start defaults:
  - `start` dispatches the slot workflow (no runner socket needed), using the
    command's values and falling back to the stored config defaults.
  - `stop`, `drain`, `rotate` reach a connected runner. `stop` ends the slot and
    forbids re-dispatch; `drain` stops buying, finishes the hold, then recycles;
    `rotate` replaces one held exit (`arg` is its IP).
  - A command is acked only after the owning runner applied it, not when it was
    received.
- **Live feed:** `POST /v1/ticket`, then `wss://<worker>/v1/socket?ticket=…`. UI
  sockets receive a full snapshot on every change; runner sockets receive commands.
- **Auth:** `POST /v1/session` exchanges `POOL_TOKEN` for a 7-day `HttpOnly`
  cookie signed with `TICKET_SECRET`; `GET` reports it, `DELETE` clears it. Every
  HTTP route accepts either that cookie or `POOL_TOKEN` bearer; sockets use a
  120 s HMAC ticket signed with the same `TICKET_SECRET`. A cookie-authenticated
  mutation with a foreign `Origin` is refused. No credential appears in a URL or
  a log line.

```bash
npx wrangler dev \
  --var POOL_TOKEN:dev-token \
  --var LEASE_SECRET:dev-lease-secret \
  --var TICKET_SECRET:dev-ticket-secret
node --import tsx scripts/edge-check.mts \
  --url http://127.0.0.1:8787 --token dev-token --lease-secret dev-lease-secret
npx wrangler deploy
```

### Cockpit browser scenario

`npm run e2e:browser` proves the cockpit in a real browser (agent-browser). In
local mode it builds the web app, starts a throwaway `wrangler dev` on free
ports with a fresh persist directory, points workflow dispatch at a local
GitHub stub, seeds one running slot and one exit, and then drives the UI:

- logs in with the pool token;
- asserts the slot and exit tables render live data;
- stops a slot, sees `delivered` then `acked`, and confirms its desired state is
  `stopped`;
- starts the slot and sees `workflow dispatched`;
- fails non-zero on any page error, console error, missing ack or missing row.

Everything is torn down afterwards (browser session, worker, stub, persist
directory). The production token is never printed. Local mode generates a
throwaway UUID, logs it nowhere, and passes it to `wrangler dev` as a `--var`
argument, so it is visible in that child's process arguments; it is not a real
credential and is discarded with the run.

```bash
npm run e2e:browser
```

The operator runs the same scenario against production after a deploy. This leg
starts nothing, seeds nothing and stubs nothing, and it **mutates the chosen
slot** (stop, then start), so pick a slot you mean to exercise. `TUXPOOL_URL`
selects production mode; keep one host spelling for the whole run.

```bash
TUXPOOL_URL=https://pool.example.com \
TUXPOOL_POOL_TOKEN=... \
TUXPOOL_SCENARIO_SLOT=slot-0 \
npm run e2e:browser
```

A screenshot of the passing local run is written to
`/tmp/opencode/cockpit-run/t15-scenario.png` (production:
`t15-scenario-production.png`).

### Secrets, deploy order and rotation

One bearer no longer does every job. Each credential has one owner and one effect:

| Secret | Where it lives | What it authorises |
|---|---|---|
| `POOL_TOKEN` | Worker secret; runner `TUXPOOL_POOL_TOKEN`; operator bearer | Runner and operator HTTP and WebSocket access. It cannot sign a Lease or a ticket. |
| `LEASE_SECRET` | Worker secret; runner `TUXPOOL_LEASE_SECRET` | Signs Lease tokens in the Pool and verifies them in each Slot's Gateway. A blank value makes the Pool issue no Leases and the Gateway serve nothing. |
| `TICKET_SECRET` | Worker secret | Signs and verifies consumer, runner and operator tickets, including the UI session cookie. |
| `RELAY_TOKEN` | Gateway relay environment; runner `TUXPOOL_RELAY_TOKEN` | `POST /v1/route` at the Gateway relay only. The relay holds no signing secret. |

Deploy order:

1. Set `LEASE_SECRET` and `TICKET_SECRET` as Worker secrets, and the new
   `TUXPOOL_LEASE_SECRET` and `TUXPOOL_RELAY_TOKEN` GitHub secrets. Set the same
   `RELAY_TOKEN` in the relay's mode-600 environment file.
2. Deploy the Worker and the slot workflow together. The workflow passes the new
   runner secrets; a Worker alone issues Leases that no Gateway can verify.
3. Confirm a Slot registers with the relay and a consumer ticket still mints.
   A partial deploy fails closed rather than borrowing another secret.

Rotation is per secret. Rotating `POOL_TOKEN` invalidates only bearer use;
rotating `TICKET_SECRET` invalidates only tickets and sessions; rotating
`RELAY_TOKEN` invalidates only route registrations; rotating `LEASE_SECRET`
invalidates only outstanding Lease tokens and must move the Worker and every
runner together. The full procedure is in
[`deploy/gateway-relay/runbook.md`](deploy/gateway-relay/runbook.md).

`GITHUB_DISPATCH_TOKEN` remains the optional workflow-dispatch credential, and
`CONSUMER_TOKEN` remains the optional consumer bearer.

## Non-negotiables

- Never lease a parent exit; never report a dead exit as ready.
- Never spend a change without recording it against a bucket.
- Never hand out a duplicate IP; a "successful change" can return an IP you already hold.
- Pacing is a protocol requirement, not a nicety: the relay ignores a second change
  inside a few seconds.
