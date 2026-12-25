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
npm run pool:snapshot                         # read-only live Pool snapshot via session login
npm run pool:command -- start slot-0          # write: start, stop, drain or rotate a slot
npm test                                      # protocol + tree tests
```

## Checks and deploy

```bash
npm run lint                                 # typecheck, test-config typecheck, knip
npm test                                     # protocol + tree tests
npm run check:issues                         # validate .scratch ticket status lines
npm run verify:server                        # Node server HTTP/WebSocket parity check
npm run verify:restart                       # Node server restart durability check
npm run verify:local-runner                  # local Docker Runner image and Slot end-to-end proof
npm run e2e:browser                          # real browser cockpit scenario
npm run deploy                               # preflight, build, Astryx doctor, immediate wrangler update
npm run prod:check                           # read-only post-deploy schema and shape check
npm run worktree:new -- --ticket <name> [--branch <name>]  # isolated worktree under .worktrees/
```

`npm run deploy` forces `--durable-objects-code-update-mode immediate`, so a
deploy cannot leave the Durable Object on its previous class. `prod:check` reads
`TUXPOOL_POOL_URL` and `TUXPOOL_POOL_TOKEN` from the environment, or from a
repo-root `.env`, and never prints the token or cookie. It asserts the live
snapshot is schema 10, so an object still on old code fails the release gate
instead of passing. It exits non-zero with a named failed check. Run it after
`npm run deploy`; it does not deploy anything.

### Live proxy funnel deploy (tickets 01–06, branch `live-proxy-funnel`)

The single source of truth for order, compatibility, rollback, and the
post-deploy checklist is the cpaa runbook
(`docs/live-proxy-funnel-deploy.md` in the cpaa repo): **tuxpool deploys
first** (additive contract changes; snapshot schema 7 adds the credential-free
proxy health summary and config block, and old configs load with defaults),
then cpaa. Deploy only after the live campaign ends: ticket 05
removes the slot workflow's self-recycle step, so worker and workflow must
land together. Tuxpool-side steps:

```bash
git checkout lp-funnel/11-integration-runbook   # branched from live-proxy-funnel @ 5c6e4eb7
# First, confirm the Worker secret exists (the pool alarm is now the sole
# dispatcher; without it every spawn fails "workflow dispatch is not configured"):
npx wrangler secret list                        # look for GITHUB_DISPATCH_TOKEN
npx wrangler secret put GITHUB_DISPATCH_TOKEN   # set if missing

# The pool dispatches slot.yml at ref=main, so the new workflow (no
# self-recycle, refillBudget input) must be on main before the worker deploys:
git checkout main && git merge --ff-only lp-funnel/11-integration-runbook
git push origin main

npm run deploy                                  # preflight, web build, Astryx doctor, wrangler
npm run prod:check                              # post-deploy gate
```

Config deltas on this branch: `SLOT_AWAITING_TIMEOUT_MS=600000` ships in
`wrangler.jsonc` `vars` (no manual step); the pool config gains optional
`PoolDefaults` fields: `maxTotalSlots` (default 8, range 1..50, replacing the
earlier hard cap of 5 concurrent runners while keeping the baseline of 2
without yield confidence), `vpnTunnelCap` (default 32, range 2..64),
`autoSpawnEnabled` (default true), `runnerMinutesCeilingMinutes` (720),
`runnerMinutesReserveMinutes` (55 floor, derived up from each dispatch's
hold), `refillBudget` (10), all defaulted when
absent from a stored config. Refused spawns are named in the cockpit
`spawnDecision` / `runnerMinutes` views. Rollback: revert the `main` merge
and push, then redeploy `a55bc95e` with `npm run deploy`; no schema
migration is involved. Full detail, env table, and live-check list: see the
cpaa runbook above.

## Container images

The Node server and local Runner images build locally from source with no
registry or push credentials:

```bash
docker build -f docker/server.Dockerfile -t tuxpool-server:latest .
docker build -f docker/runner.Dockerfile -t tuxpool-runner:latest .
```

See [`docker/README.md`](docker/README.md) for run commands, environment
variables, relay SSH key handling, Runner capabilities and host networking
notes.

`npm run verify:local-runner` is the documented local Docker integration proof.
It builds the Runner image, starts the Node server on a free loopback port and
temporary SQLite data folder, launches a local Runner container for `slot-0`
through the local Docker launcher, and asserts the container labels and
capabilities, entrypoint relay key handling, HTTP and WebSocket Pool connection,
Runner report in the Snapshot, relay configuration, stop and drain cleanup,
orphan reap after a server restart and a named failed start for a missing
image. It spends no Tuxler changes, does not contact the production Gateway
relay, and removes every container, process, data folder and image it creates.
Actual outbound SSH tunnel setup, route registration and a live cpaa Lease
remain the cutover proof in ticket 10.

Compose and systemd notes for ticket 09: mount `/var/run/docker.sock` into the
server container and point `TUXPOOL_RUNNER_IMAGE` at the locally built Runner
tag. The default Runner host networking expects the server to listen on host
loopback (`--network host` or a published loopback port) so
`TUXPOOL_POOL_URL=http://127.0.0.1:8787` and the Gateway loopback work. Require
`/dev/net/tun` on the host, supply the `TUXPOOL_RELAY_*` settings and mode-600
relay key through the gitignored env file or mounted key file, and add
`TUXPOOL_RUNNER_SECURITY_OPT=apparmor=unconfined` only on hosts whose AppArmor
profile denies `ip netns add`. Run `npm run verify:local-runner` on the target
host before starting the stack.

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
- **VPN Gate and auto slots:** `vpngate` is an Exit source identified by
  `vpngate:<HostName>` and dialled through the holding runner's local tunnel
  SOCKS5 proxy. Runners report per-slot `tunnelHealth` with the egress node or
  fallback identity, active US exit tunnels, last list refresh, online US nodes,
  effective tunnel cap and US exit share, supervisor status, named skip, last
  failure, last cleanup result and a server-evaluated staleness flag. Config
  defaults expose `autoSpawnEnabled` (default true, env
  `TUXPOOL_AUTO_SPAWN_ENABLED`), `maxTotalSlots` (default 8, range 1..50, env
  `TUXPOOL_AUTO_SPAWN_MAX_SLOTS`) and `vpnTunnelCap` (default 32, range 2..64,
  env `TUXPOOL_VPN_TUNNEL_CAP`); the snapshot publishes stored defaults plus
  `effectiveDefaults` with source provenance. The pool's dispatch passes the
  effective values to the slot workflow plus provenance inputs
  `TUXPOOL_AUTO_SPAWN_ENABLED_SOURCE`, `TUXPOOL_AUTO_SPAWN_MAX_SLOTS_SOURCE`
  and `TUXPOOL_VPN_TUNNEL_CAP_SOURCE` (`config`, `environment` or `default`)
  so the runner's startup config log reports the same origin as the snapshot.
  The pool reconciles ephemeral `auto-<n>` slots from fresh
  runner-reported US VPN Gate inventory, marks them `auto` in the snapshot,
  drains surplus or unseeded slots gracefully, and suppresses auto-spawn on
  operator stop or drain of an auto slot until auto-spawn is toggled or the
  total ceiling changes. Auto-spawn decisions carry named reasons, auto slots
  never enter `config.slots`, and the snapshot schema is 10 for all of these
  fields and the `vpngate` per-source summaries.
- **Live feed:** `POST /v1/ticket`, then `wss://<worker>/v1/socket?ticket=…`. UI
  sockets receive a full snapshot on every change; runner sockets receive commands.
- **Auth:** `POST /v1/session` exchanges `POOL_TOKEN` for a 7-day `HttpOnly`
  cookie signed with `TICKET_SECRET`; `GET` reports it, `DELETE` clears it. Every
  HTTP route accepts either that cookie or `POOL_TOKEN` bearer, except
  `GET /v1/exit-fill-candidates`: it is bearer-only because it returns
  server-side proxy credentials, so a UI session cookie is refused with 403.
  Sockets use a 120 s HMAC ticket signed with the same `TICKET_SECRET`. A
  cookie-authenticated mutation with a foreign `Origin` is refused. No credential
  appears in a URL or a log line.

```bash
npx wrangler dev \
  --var POOL_TOKEN:dev-token \
  --var LEASE_SECRET:dev-lease-secret \
  --var TICKET_SECRET:dev-ticket-secret
node --import tsx scripts/edge-check.mts \
  --url http://127.0.0.1:8787 --token dev-token --lease-secret dev-lease-secret
npx wrangler deploy
```

### Cockpit Destinations

The cockpit has three Destinations: **Slots**, **Exits** and **Config**. The
server-side **Command log**, the Snapshot `commands` array and `/v1/command`
remain for Slot controls; there is no Commands Destination and the Slot
Inspector no longer embeds Recent commands. Unknown hashes such as the retired
`#/commands` fall back to Slots.

### Cockpit browser scenario

`npm run e2e:browser` proves the cockpit in a real browser (agent-browser). In
local mode it builds the web app, starts a throwaway `wrangler dev` on free
ports with a fresh persist directory, points workflow dispatch at a local
GitHub stub, seeds one running slot and one exit, and then drives the UI:

- logs in with the pool token, opening the retired `#/commands` hash to prove
  it falls back to Slots;
- asserts the slot and exit tables render live data;
- stops a slot, sees `delivered` then `acked`, and confirms its desired state is
  `stopped`;
- starts the slot and sees `workflow dispatched` on its Slot control;
- checks the Proxy health section and summary in Config;
- removes a Slot with the permanent-removal dialog and toast, sees its row
  disappear from Config and Slots, and adds it back;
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

For a production verification that issues no Pool commands and never mutates a
Slot, add `--read-only`. It requires `TUXPOOL_URL` and `TUXPOOL_POOL_TOKEN`,
signs in, checks the Slots per-source summary and the Exits source tags with no
source filter, and leaves the pool unchanged.

```bash
TUXPOOL_URL=https://pool.example.com \
TUXPOOL_POOL_TOKEN=... \
npm run e2e:browser -- --read-only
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
