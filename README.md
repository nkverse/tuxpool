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
consumer ──CONNECT──▶ Gateway relay (stable addr) ──▶ runner Gateway ──▶ tree pool (depth 3)
                                                                            │
                                                              root exit ──▶ child ──▶ grandchild
                                                                            │
cockpit ◀── WebSocket ── self-hosted Pool server (Node + SQLite) ◀─────────┘  (live state + control)
```

- **Gateway relay**: the only thing with a stable consumer address. Terminates
  `CONNECT`, authenticates the key, routes to a Slot's Gateway, leases an exit,
  pipes bytes, releases. It holds only `RELAY_TOKEN`.
- **Tree pool**: one Tuxler session per tree node; a node's exit is the tunnel
  its children dial through. Leaves are leasable; parents are tunnels.
- **Pool server**: one self-hosted Node process runs the runtime-agnostic Pool
  core, the HTTP/WebSocket edge and the built Cockpit. It persists its state in
  SQLite under the data folder, runs its reconcile alarm on an in-process timer,
  and binds loopback only by default.
- **Slot launcher**: local Docker containers launched on demand through the
  Docker socket are the default. The GitHub Actions workflow dispatch path stays
  available as an optional fallback behind `TUXPOOL_SLOT_LAUNCHER=github`.
- **Cockpit**: `/`, with Slots, Exits and Config Destinations. Live exits,
  per-country yield, change budget, per-key usage, start/stop/rotate.

## Commands

```bash
npm run probe:depth -- --depth 1 --branch 5   # build a tree, report the yield
npm run probe:us                              # US yield inside a child bucket
npm run probe:ban                             # plan + hosting-ban check, 0 changes
npm run pool:snapshot                         # read-only live Pool snapshot via session login
npm run pool:command -- start slot-0          # write: start, stop, drain or rotate a slot
npm run server                                # self-hosted Pool server on 127.0.0.1:8787
npm test                                      # unit and model tests
```

## Checks and deploy

```bash
npm run preflight                            # pinned Node major and install sentinels
npm run lint                                 # typecheck, web typecheck, test typecheck, knip, canonical, repo refs
npm test                                     # unit and model tests
npm run check:issues                         # validate .scratch tickets and docs prose rules
npm run check:repo-refs                      # canonical repository owner in operational files
npm run verify:server                        # Node server HTTP/WebSocket parity check on temp SQLite
npm run verify:restart                       # Node server restart durability and catch-up check
npm run verify:local-runner                  # local Docker Runner image and Slot end-to-end proof
npm run e2e:browser                          # real browser cockpit scenario on the Node server
npm run prod:check                           # read-only live snapshot schema and shape check
npm run worktree:new -- --ticket <name> [--branch <name>]  # isolated worktree under .worktrees/
npm run worktree:clean                       # remove merged worktrees, branches and port entries
```

`npm run gate:all` runs the non-Docker gate set (lint, test, check:issues,
web:build, verify:server, verify:restart, e2e:browser and the Astryx doctor
checks). `npm run verify:local-runner` is not part of `gate:all` because it
requires a reachable Docker daemon and builds the Runner image; run it explicitly
on a Docker host.

The default runtime and deployment live in the infrastructure repository at
`/home/cipherlogs/Repos/AI/infra` (`cipherlogs/infra`). It owns the Docker
Compose stack, systemd boot unit, env example and runbooks:

- [`/home/cipherlogs/Repos/AI/infra/README.md`](/home/cipherlogs/Repos/AI/infra/README.md)
  for stack layout, env, Tailscale Serve, backup and restore, and the optional
  GitHub launcher.
- `/home/cipherlogs/Repos/AI/infra/runbooks/cutover.md` for the fresh local
  stack and cpaa switch.
- `/home/cipherlogs/Repos/AI/infra/runbooks/backup-restore.md` for SQLite
  backup and restore.
- `/home/cipherlogs/Repos/AI/infra/runbooks/github-launcher.md` for the optional
  GitHub Actions launcher fallback, including its public-reachable Pool URL
  requirement.
- `/home/cipherlogs/Repos/AI/infra/runbooks/tailscale-serve.md` for private
  tailnet HTTPS Cockpit access.
- `/home/cipherlogs/Repos/AI/infra/runbooks/decommission.md` for the historical
  Cloudflare decommission record.

The Pool is deployed with the stack, not with an application deploy script:

```bash
cd /home/cipherlogs/Repos/AI/infra
docker compose config
docker compose build
docker compose up -d
docker compose ps
curl -sS http://127.0.0.1:8787/health
```

The Cockpit is then at `http://localhost:8787` (or through Tailscale Serve on the
private tailnet). The first reconcile tick starts one local Runner container for
`slot-0` through the Docker socket. Application logs are the container logs
only; there is no hosted logging or request quota.

`prod:check` reads `TUXPOOL_POOL_URL` and `TUXPOOL_POOL_TOKEN` from the
environment, or from a repo-root `.env`, and never prints the token or cookie.
Point it at the local stack with the infra `.env` values (do not rely on a stale
tuxpool `.env`):

```bash
TUXPOOL_POOL_URL=http://127.0.0.1:8787 \
TUXPOOL_POOL_TOKEN="$(grep '^POOL_TOKEN=' ../infra/.env | cut -d= -f2-)" \
npm run prod:check
```

It asserts the live snapshot is schema 10 and exits non-zero with a named failed
check. It reads only and does not deploy or mutate anything.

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
It builds the production Runner image, then a temporary probe overlay image
`FROM` it that swaps `scripts/runner.mts` with `scripts/runner-probe.mts`; the
production image has no probe file and no command override seam. It starts the
Node server on a free loopback port and temporary SQLite data folder, launches a
local Runner container for `slot-0` through the local Docker launcher using the
overlay image and production command, and asserts the container labels,
production `Cmd` for `scripts/runner.mts`, capabilities, entrypoint relay key
handling, HTTP and WebSocket Pool connection, Runner report in the Snapshot,
relay configuration, stop and drain cleanup, orphan reap after a server restart
and a named failed start for a missing image. It spends no Tuxler changes, does
not contact the production Gateway relay, and removes every container, process,
data folder and built image it creates.

The shared stack lives in `/home/cipherlogs/Repos/AI/infra`: mount
`/var/run/docker.sock` into the server container, point `TUXPOOL_RUNNER_IMAGE`
at the locally built Runner tag, and keep the server reachable at the configured
`TUXPOOL_POOL_URL`. The default Runner host networking expects the server to
listen on host loopback (`--network host` or a published loopback port) so
`TUXPOOL_POOL_URL=http://127.0.0.1:8787` and the Gateway loopback work. Require
`/dev/net/tun` on the host, supply the `TUXPOOL_RELAY_*` settings and mode-600
relay key through the gitignored env file or mounted key file, and add
`TUXPOOL_RUNNER_SECURITY_OPT=apparmor=unconfined` only on hosts whose AppArmor
profile denies `ip netns add`. Run `npm run verify:local-runner` on the target
host before starting the stack. See the infra README and runbooks for the
complete commands.

## Runner model

A **slot** is one Runner process with one egress IP, and therefore one
`(account, egress IP)` bucket. The slot launcher starts the Runner: a local
Docker container by default, or a GitHub Actions runner through the optional
workflow fallback.

1. The runner logs in and reads *its own* bucket state (`clientIp`, `changesUsed`).
   If the address already spent changes today, it recycles immediately; no ledger
   needed, the relay is the ledger.
2. Otherwise it buys `roots` root exits from that bucket, fans each into `branch`
   children (depth 1), and holds the forest.
3. When the hold ends or the bucket is spent, it exits without re-dispatching
   itself. The Pool server sees the socket close and its alarm starts the same
   slot again through the configured launcher, so a fresh Runner takes over.
4. The Pool server's alarm timer is the sole scheduled dispatcher; it also
   replaces a slot that died without finishing. The
   `.github/workflows/supervisor.yml` script remains a manual-only safety net,
   with no schedule of its own.

Concurrency is grouped **per slot**, so every slot the Pool config declares (one
by default) runs in parallel. The demo's
`group: tuxler-pool-${os}` allowed exactly one run per OS; that is the line this
model fixes.

## Pool server

Shared state and control live in one self-hosted Node server (`src/node/`),
running the runtime-agnostic Pool core (`src/pool/core.ts`). It is the single
source of truth for exits; the old `pool-state` git branch is history now, not
an input.

- **Persistence:** one SQLite file in the data folder (`tuxpool.sqlite`, WAL,
  one atomic transaction per persist). Slots, intent, commands, Leases, exits,
  Settings and the alarm time survive a container restart or host reboot. The
  Node host (`src/node/pool-host.ts`) runs one single-writer queue and an
  in-process timer targeting the earliest reconcile interval, Slot deadline,
  command ack deadline and Lease expiry; startup runs catch-up reconciliation
  immediately when the stored alarm is due or past.
- **Registry:** `POST /v1/register`, `/v1/heartbeat`, `/v1/prune`,
  `/v1/unregister`; `GET /v1/list` and `GET /v1/snapshot`. One instance means the
  duplicate rule runs one-at-a-time, so there is no compare-and-swap and no lost
  update.
- **Control:** `POST /v1/command` with `{ action, slot, arg, params }`, plus
  `GET /v1/config` and `PUT /v1/config` for the slot inventory and start defaults:
  - `start` asks the selected slot launcher to start a Runner (no runner socket
    needed), using the command's values and falling back to the stored config
    defaults. Local Docker is the default; GitHub workflow dispatch is the
    optional fallback.
  - `stop`, `drain`, `rotate` reach a connected runner. `stop` ends the slot and
    forbids re-launch; `drain` stops buying, finishes the hold, then recycles;
    `rotate` replaces one held exit (`arg` is its IP).
  - A command is acked only after the owning runner applied it, not when it was
    received.
- **VPN Gate and auto slots:** `vpngate` is an Exit source identified by
  `vpngate:<HostName>` and dialled through the holding runner's local tunnel
  SOCKS5 proxy. Runners report per-slot `tunnelHealth` with the egress node or
  fallback identity, active US exit tunnels, last list refresh, online US nodes,
  effective tunnel cap and US exit share, supervisor status, named skip, last
  failure, last cleanup result and a server-evaluated staleness flag. Config
  defaults expose `autoSpawnEnabled` (default true in the shared config, fresh
  Node Pool seeds false, env `TUXPOOL_AUTO_SPAWN_ENABLED`), `maxTotalSlots`
  (default 8 in the shared config, fresh Node Pool seeds 1, range 1..50, env
  `TUXPOOL_AUTO_SPAWN_MAX_SLOTS`) and `vpnTunnelCap` (default 32, range 2..64,
  env `TUXPOOL_VPN_TUNNEL_CAP`); the snapshot publishes stored defaults plus
  `effectiveDefaults` with source provenance. The pool's launcher start passes the
  effective values to the runner plus provenance inputs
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
- **Live feed:** `POST /v1/ticket`, then `ws(s)://<pool-host>/v1/socket?ticket=...`.
  UI sockets receive a full snapshot on every change; runner sockets receive
  commands.
- **Auth:** `POST /v1/session` exchanges `POOL_TOKEN` for a 7-day `HttpOnly`
  cookie signed with `TICKET_SECRET`; `GET` reports it, `DELETE` clears it. Every
  HTTP route accepts either that cookie or `POOL_TOKEN` bearer, except
  `GET /v1/exit-fill-candidates`: it is bearer-only because it returns
  server-side proxy credentials, so a UI session cookie is refused with 403.
  Sockets use a 120 s HMAC ticket signed with the same `TICKET_SECRET`. A
  cookie-authenticated mutation with a foreign `Origin` is refused. No credential
  appears in a URL or a log line.

Run a local server against a temporary SQLite data folder for development:

```bash
npm run web:build
TUXPOOL_DATA_DIR=tmp/data TUXPOOL_BIND_PORT=8787 \
POOL_TOKEN=dev-token LEASE_SECRET=dev-lease-secret \
TICKET_SECRET=dev-ticket-secret CONSUMER_TOKEN=dev-consumer-token \
npm run server
node --import tsx scripts/edge-check.mts \
  --url http://127.0.0.1:8787 --token dev-token --lease-secret dev-lease-secret \
  --consumer-token dev-consumer-token
```

`npm run verify:server` wraps that sequence on free ports with a fresh temporary
SQLite folder. The default launcher for a real local stack is Docker; set
`TUXPOOL_SLOT_LAUNCHER=github` only for the documented optional fallback.

### Cockpit Destinations

The cockpit has three Destinations: **Slots**, **Exits** and **Config**. The
server-side **Command log**, the Snapshot `commands` array and `/v1/command`
remain for Slot controls; there is no Commands Destination and the Slot
Inspector no longer embeds Recent commands. Unknown hashes such as the retired
`#/commands` fall back to Slots.

### Cockpit browser scenario

`npm run e2e:browser` proves the cockpit in a real browser (agent-browser). In
local mode it builds the web app, starts a throwaway Node server on free
loopback ports with a temporary SQLite data folder, points workflow dispatch at
a local GitHub stub, seeds one running slot and one exit, and then drives the
UI:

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

Everything is torn down afterwards (browser session, Node server, stub,
temporary SQLite folder). The production token is never printed. Local mode
generates throwaway per-run secrets and logs none of them; they are not real
credentials and are discarded with the run.

```bash
npm run e2e:browser
```

The operator runs the same scenario against the live Pool. This leg starts
nothing, seeds nothing and stubs nothing, and it **mutates the chosen slot**
(stop, then start), so pick a slot you mean to exercise. `TUXPOOL_URL` selects
production mode; keep one host spelling for the whole run.

```bash
TUXPOOL_URL=http://127.0.0.1:8787 \
TUXPOOL_POOL_TOKEN=... \
TUXPOOL_SCENARIO_SLOT=slot-0 \
npm run e2e:browser
```

For a production verification that issues no Pool commands and never mutates a
Slot, add `--read-only`. It requires `TUXPOOL_URL` and `TUXPOOL_POOL_TOKEN`,
signs in, checks the Slots per-source summary and the Exits source tags with no
source filter, and leaves the pool unchanged.

```bash
TUXPOOL_URL=http://127.0.0.1:8787 \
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
| `POOL_TOKEN` | Pool server env (`/home/cipherlogs/Repos/AI/infra/.env`); runner `TUXPOOL_POOL_TOKEN`; operator bearer | Runner and operator HTTP and WebSocket access. It cannot sign a Lease or a ticket. |
| `LEASE_SECRET` | Pool server env; runner `TUXPOOL_LEASE_SECRET` | Signs Lease tokens in the Pool and verifies them in each Slot's Gateway. A blank value makes the Pool issue no Leases and the Gateway serve nothing. |
| `TICKET_SECRET` | Pool server env | Signs and verifies consumer, runner and operator tickets, including the UI session cookie. |
| `RELAY_TOKEN` | Gateway relay `/etc/tuxpool/relay.env`; runner `TUXPOOL_RELAY_TOKEN` | `POST /v1/route` at the Gateway relay only. The relay holds no signing secret. |

Deploy order:

1. Put fresh `POOL_TOKEN`, `LEASE_SECRET`, `TICKET_SECRET` and optional
   `CONSUMER_TOKEN` values in the gitignored infra `.env` (mode 600). Set the
   matching runner values for the launcher: the local Docker launcher passes
   them from the server environment, while the optional GitHub launcher uses
   `TUXPOOL_LEASE_SECRET` and `TUXPOOL_RELAY_TOKEN` GitHub secrets. Set the same
   `RELAY_TOKEN` in the relay's mode-600 environment file.
2. Rebuild and restart the self-hosted stack with the infra runbook so the
   server and every local Runner use the new values together. A server alone
   would issue Leases that no Gateway can verify.
3. Confirm a Slot registers with the relay and a consumer ticket still mints.
   A partial deploy fails closed rather than borrowing another secret.

Rotation is per secret. Rotating `POOL_TOKEN` invalidates only bearer use;
rotating `TICKET_SECRET` invalidates only tickets and sessions; rotating
`RELAY_TOKEN` invalidates only route registrations; rotating `LEASE_SECRET`
invalidates only outstanding Lease tokens and must move the Pool server and
every runner together. The full procedure is in
[`deploy/gateway-relay/runbook.md`](deploy/gateway-relay/runbook.md) and the
infra runbooks.

`GITHUB_DISPATCH_TOKEN` remains the optional workflow-dispatch credential for
the GitHub launcher fallback, and `CONSUMER_TOKEN` remains the optional consumer
bearer.

## Non-negotiables

- Never lease a parent exit; never report a dead exit as ready.
- Never spend a change without recording it against a bucket.
- Never hand out a duplicate IP; a "successful change" can return an IP you already hold.
- Pacing is a protocol requirement, not a nicety: the relay ignores a second change
  inside a few seconds.
