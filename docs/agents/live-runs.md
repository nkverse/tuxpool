# Live runs

How to get live evidence from a real Slot without touching production state. This is a
reference for the `.github/workflows/live-slot.yml` workflow (a GitHub Actions evidence
harness), not a tutorial; the rules a ticket must satisfy are in `spec-contracts.md`. The
default self-hosted runtime uses local Docker Runner containers and is documented in
`README.md` and `/home/cipherlogs/Repos/AI/infra/README.md`.

## When to use it

A ticket needs live evidence: a claim about what the real Tuxler relay host, a real egress Bucket
or a real probe sweep does, which the local seams (`npm run verify:server`,
`npm run verify:restart`, `npm run verify:local-runner`, `npm run e2e:browser`, `npm test`)
cannot prove. §14 and §15 of `docs/measurements.md` are what this produces.

## Gateway relay settings

The Slot publishes its Gateway by opening an outbound SSH reverse tunnel to the Gateway relay.
The consumer dials the Gateway relay's stable endpoint, not the runner, and does not run on the
Gateway relay. The host is built from `deploy/gateway-relay/runbook.md`.

| Setting | Kind | Meaning |
|---|---|---|
| `TUXPOOL_RELAY_HOST` | variable | The Gateway relay's SSH host, a public address or DNS name a runner can reach. Blank means no tunnel. |
| `TUXPOOL_RELAY_USER` | variable | The Gateway relay SSH account, `tunnel` in the runbook. |
| `TUXPOOL_RELAY_PORT` | variable | That account's SSH port. Blank means 22. |
| `TUXPOOL_RELAY_SSH_KEY` | secret | The private key for `tunnel@<gateway-relay>`; its public half is in that account's `authorized_keys`. |
| `TUXPOOL_RELAY_STABLE_HOST` | variable | The stable endpoint host the consumer dials. Blank keeps local mode. |
| `TUXPOOL_RELAY_STABLE_PORT` | variable | The stable endpoint port. Blank means 1080. |
| `TUXPOOL_RELAY_ADMIN_PORT` | variable | The Gateway relay admin port, reached through the runner's loopback `-L`. Blank means 8787. |
| `TUXPOOL_RELAY_TOKEN` | secret | Route registration at `POST /v1/route`. Not a Lease or Pool credential. The Gateway relay reads the same value as `RELAY_TOKEN`. |
| `TUXPOOL_LEASE_SECRET` | secret | The Lease signing key. Blank starts no Gateway and publishes no address. |

The Gateway relay side names the same values differently: `RELAY_BIND_HOST:RELAY_SOCKS_PORT` is
the stable endpoint (`1080` by default), `RELAY_ADMIN_PORT` is the admin port, and `RELAY_TOKEN`
is the route token. Runners do not join the private network; they only need public SSH. The
consumer joins the private network for the default bind.

### New secrets

`POOL_TOKEN`, `LEASE_SECRET`, `TICKET_SECRET` and `RELAY_TOKEN` replace the one overworked token.
The runner reads `TUXPOOL_POOL_TOKEN`, `TUXPOOL_LEASE_SECRET` and `TUXPOOL_RELAY_TOKEN`. The
self-hosted Pool server holds `POOL_TOKEN`, `LEASE_SECRET` and `TICKET_SECRET` in the
gitignored infra `.env` (`/home/cipherlogs/Repos/AI/infra/.env`) and passes them to local
Runners or GitHub launcher secrets. The Gateway relay holds only `RELAY_TOKEN`. A live run that
starts a Gateway needs `TUXPOOL_LEASE_SECRET`, and one that registers a route needs
`TUXPOOL_RELAY_TOKEN`. A deployment that provides neither starts no Gateway and publishes no
address. The full deploy order and per-secret rotation are in
`deploy/gateway-relay/runbook.md` section 13 and the infra runbooks.

### Bind mode and risk

The Gateway relay binds its private network address by default (`RELAY_BIND_MODE=private`,
`RELAY_PUBLIC_BIND=0`). That keeps the bearer token and the proxied bytes on the private network;
the recommended private network is a WireGuard mesh such as Tailscale. A public bind is an
explicit opt-in (`RELAY_BIND_MODE=public`, `RELAY_PUBLIC_BIND=1`, firewall opened for 1080). Risk:
the SOCKS5 bearer token crosses the internet in plaintext, so anyone on the path can use a Lease
for its remaining lifetime. The firewall, the socket caps and the 30 minute TTL bound that risk;
they do not remove it. Never enable public mode on a throwaway proof host.

The host needs `AllowTcpForwarding remote` and `PermitListen` restricted to loopback. The runner
asks for `-R 127.0.0.1:...` with `GatewayPorts=no`, and reaches the admin listener through the
loopback `-L`, never a public port.

## Consumer machine

The consumer dials the stable endpoint over the private network, so the machine that runs it
must be on that network. Join it once:

```bash
sudo tailscale up
tailscale status
tailscale ip -4
ping <relay tailscale address>
```

`tailscale up` opens a browser for approval; approve the node from the tailnet admin console,
never from memory of an old key. `tailscale status` lists the peers, `tailscale ip -4` prints
this machine's own `100.x` address, and `ping` proves the relay's address answers. A consumer
that dials the public address belongs to the public-bind opt-in instead, with the risk
recorded in runbook section 9.

Gotcha: `tailscale up` can fail to create `tailscale0` when the running kernel lacks the tun
module. Reboot into the installed kernel and check again; `uname -r` names the running kernel,
and it differs from the installed one after a kernel upgrade.

`npm run check:tailnet` runs these checks for you: tailscale login, this machine's tailscale
address, and a TCP connection to `TUXPOOL_RELAY_STABLE_HOST:PORT` (1080 by default). It prints
the exact fix for whichever one fails.

## Dispatch

```bash
gh workflow run live-slot.yml --ref <branch> \
  -f roots=3 -f branch=2 -f holdMinutes=10 -f rotateBelow=250
```

`--ref` is the branch that carries the code under test. The workflow is checked in, so any
branch that has it can dispatch it; a run started on a feature branch recycles onto that same
feature branch.

One Slot group holds one run: concurrency is `tuxpool-slot-<slot>`, per slot index. A duplicate
dispatch for an index that is already running queues behind it instead of starting a second
Slot, so check `gh run list --workflow slot.yml --branch main` before dispatching; a queued
duplicate looks like nothing happening.

## Status commands

- `npm run pool:snapshot [-- --json]` reads the owner snapshot from `GET /v1/snapshot`.
  It logs in with `POST /v1/session` using `TUXPOOL_POOL_URL` and `TUXPOOL_POOL_TOKEN`
  (environment or repo-root `.env`) and sends the session cookie, so it works against
  production where a direct bearer read may be refused. The default output prints an
  `Exits by source` table with exit and lease counts and the `proxyHealth.bySource` live
  count, average lifetime (`ms` under one second, `s` above or `no samples`), and lifetime
  sample count for `tuxler`, `p2p-residential` and `vpngate`, then slots (`slot`,
  `connected`, `leasable`, `gateway`, `runId`) and leases (`id`, `slot`, `source`,
  `exitIp`, `consumer`, `username`). `--json` prints the raw snapshot body unchanged,
  including `tunnelHealth`, `effectiveDefaults` and auto slot markers. The token and
  cookie are never printed.
- `npm run pool:command -- <action> <slot> [arg]` is the write tool for the same
  authenticated Pool: actions are `start` (optional country or `any`), `stop`, `drain`,
  and `rotate` (optional exit IP). It logs in with `POST /v1/session`, sends
  `POST /v1/command` with the session cookie and a same-origin `Origin` header, prints
  the sanitized JSON response with no token, cookie or credentials, and exits non-zero
  on failure. `--help` lists the actions and their arguments. Use `npm run pool:snapshot`
  for read-only checks.
- Measuring per-source counts and lifetimes during a live run: run `npm run pool:snapshot`
  at the start and end of the hold, or periodically, and record the timestamp with the
  `Exits by source` rows. For raw values, `npm run pool:snapshot -- --json` carries
  `proxyHealth.bySource.tuxler`, `proxyHealth.bySource["p2p-residential"]` and
  `proxyHealth.bySource.vpngate` with `live`, `averageLifetimeMs` and
  `lifetimeSamples`, and `exits[].source` gives exit counts. Report the sample count
  with the averages; a live count alone is a
  point-in-time snapshot, not a lifetime comparison.
- `npm run relay:status -- --routes --metrics --version` reads `RELAY_TOKEN` on the relay host
  and curls the loopback admin listener, so the token never reaches this machine. It takes the
  same `TUXPOOL_RELAY_ADMIN_*` names as `relay:push`.
- `npm run check:tailnet` checks the consumer side and prints the exact fix when it fails.
- `npm run live:proof` adds a `supply:` line to a no-supply exit, for example
  `supply: slots=1 connected=1 leasable=0 leases=3 holders=consumer-1:3`. When the feed
  credential cannot read `/v1/snapshot`, set `TUXPOOL_SNAPSHOT_TOKEN` to the Pool token for
  that read.

After a code change on the relay, `npm run relay:push` (runbook section 8) deploys it and
confirms the running commit; `npm run relay:status -- --version` reads that commit back.

The cpaa side holds the Leases the pool issued. Rows registered by the pool:

```bash
docker exec syntheflow-postgres psql -U postgres -d syntheflow -c 'select username, host, port, source, status from "ProxyProfile" where source like '\''tuxpool:%'\'';'
```

The api log is `/home/cipherlogs/Repos/AI/cpaa/logs/api.log`.

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `roots` | `"3"` | Root exits to buy from this run's egress Bucket. |
| `branch` | `"2"` | Children per Root. |
| `country` | `"US"` | Exit country, passed as `--country`. |
| `holdMinutes` | `"10"` | Minutes to hold the forest in one Cycle. |
| `probeIntervalMs` | `"30000"` | Probe held exits every N ms. |
| `rotateBelow` | `"250"` | End the Cycle when the own Bucket is dry and fewer than N exits are leasable. `250` is above the maximum forest (20 Roots × 11 exits), so the default means "rotate whenever the own Bucket is dry", whatever the tree size. A lower value (e.g. `1`) keeps holding a dry Bucket instead, which is the cadence arm §15 records. |
| `forcedDemand` | `"0"` | Demand floor injected into the runner for the demand-driven live experiment. `0` leaves demand at zero, preserving the no-Pool behaviour; a positive value forces demand above the minimal floor. |
| `requirePartiallySpentBucket` | `"false"` | Choose a metered bucket with `0 < used < limit` and a future relay reset instant, for the spent-bucket gate relaxation experiment. With `allowPartiallySpentBucket=true` and a high `forcedDemand`, a full demand-driven forest builds on the pre-spent bucket. |
| `partialMinRemainingChanges` | `"1"` | Minimum remaining allowance the partially spent bucket must have; raise it when the experiment needs more than one home purchase. |
| `cycle` | `"1"` | Cycle number in the chain; the Recycle step increments it. Leave it alone when dispatching. |
| `maxCycles` | `"2"` | Last Cycle in the chain. A dispatch recycles itself up to this many Cycles, each on a fresh runner and a fresh egress. |

## What the run does

- In the manual live-evidence workflow, before the runner step every cycle runs
  `Select egress proxy`: `npm run probe:sweep -- --write-env` reads this runner's
  direct egress IP (ipify/ipwho, no Tuxler credentials), fetches stormsia's free
  proxy list, tests up to 60 candidates
  (six at a time through a concurrent worker pool, three relay-host attempts per
  candidate) with login-only Tuxler sessions (zero Changes), and exports the first
  proxy whose session returns login/account frames + `YOUR_IP` with no
  `BANNED_IP_HOSTING` through the settle window, `YOUR_IP` different from the
  runner's direct egress IP, and a fresh bucket on that egress IP
  (`changesUsed === 0`; the runner refuses any bucket with changes already spent,
  so a proxy that already spent its bucket is skipped instead of recycling
  forever) as `TUXLER_PROXY` in `$GITHUB_ENV`. When run with pool env, the step also
  reads the pool snapshot and excludes a running slot's previous bucket egress IP
  and active Lease identities, so a flaky proxy that failed without spending a
  change is not picked again on the next dispatch. A passing login slower than 30 s
  is rejected, and the proxy must
  carry three consecutive fresh connections to Tuxler's entry host before it is
  accepted; otherwise the sweep moves to the next candidate.
  Feed `out_ip` is logged for visibility but
  is not trusted (multi-exit proxies advertise stale values). Rows with a non-empty
  `auth_pass` use the feed's real proxy credentials, and the full credential URL is
  written silently to `$GITHUB_ENV`; logs only ever print the credential-free
  protocol/host/port label. If none passes, the step fails before the slot spends a
  Change. Each recycled cycle re-runs the sweep for a fresh proxy. The same `npm run
  probe:sweep` runs locally (with `.env` credentials) for Stage 1 evidence. Tuxler
  currently sends no positive `UNBANNED_IP_HOSTING` frame even on residential egress;
  absence of `BANNED_IP_HOSTING` through a short settle window is the login-only pass
  signal, and the slot's own exit probe proves real exit traffic.
- Production `slot.yml` has no separate pre-run `Select egress proxy` step: the
  runner selects its own egress before Tuxler login on every dispatch. It tries
  non-US VPN Gate nodes first, then US VPN Gate nodes only when no non-US node
  passes, then the existing sweep feeds, and cleans up its tunnel supervisor at
  cycle end. The selected credential-free identity is reported to the Pool for
  egress exclusion. Manual `probe:sweep` selection keeps its existing behaviour,
  and an explicit `TUXLER_PROXY` pin is still honoured without runner selection.
  The live-evidence workflow keeps its manual `Select egress proxy` sweep step.
- One Slot on `ubuntu-latest`, one real egress Bucket, **no pool connection**: it sets no
  `TUXPOOL_POOL_URL` / `TUXPOOL_POOL_TOKEN`, so there is no shared dedupe, no cockpit channel
  and no production state touched. It also sets none of the Gateway relay settings and no
  `TUXPOOL_LEASE_SECRET`, so no Gateway starts, no route registers, and the run proves only the
  forest, not the data plane. A run that needs the data plane adds the settings above to the
  workflow in the pull request that needs the evidence.
- The runner writes `recycle`, `reason`, `egress_ip`, `unique_ips`, `leasable` and
  `changes_spent` to the step output; the `Run outputs` step echoes them even when the run
  step failed, so the log always states the outcome.
- If `recycle` is `yes` and `cycle < maxCycles`, the `Recycle this slot` step re-dispatches
  this workflow on the same ref with `cycle` incremented and every other input unchanged.
  That is how one dispatch evidences rotation: the second Cycle opens on a different egress
  with a fresh `0/10` Bucket.

## Harvesting evidence

```bash
gh run list --workflow live-slot.yml --branch <branch>
gh run watch <id> --exit-status --interval 20
gh run view <id> --log
```

`gh run view --log` prefixes every line with a timestamp, which is what the time-based claims
in `docs/measurements.md` (cadence between sweeps, hold start to rotate) need. Quote the
verbatim lines the measurement uses, as §14 and §15 do, and state the cost in Changes.

## Where the evidence goes

`docs/measurements.md`, as the next numbered section, matching §14/§15: the command and env
overrides, the loose Cycle numbers or run links, the verbatim lines, a "what it shows" list
with one bullet per claim, and the cost. A ticket's `## Comments` entry then points at that
section rather than pasting the log.

## The rule

This workflow is permanent. Never copy it to a temporary file, and never push a live workflow
to `main` to make `gh workflow run` resolve it: dispatch it on the branch instead. If a run
needs a shape this workflow does not have, add an input or a step here, in the same pull
request as the code that needs it.
