# Live runs

How to get live evidence from a real Slot without touching production state. This is a
reference for the `.github/workflows/live-slot.yml` workflow, not a tutorial; the rules a
ticket must satisfy are in `spec-contracts.md`.

## When to use it

A ticket needs live evidence: a claim about what the real relay, a real egress Bucket or a
real probe sweep does, which the local seams (`npm run verify:worker`, `npm run e2e:browser`,
`npm test`) cannot prove. §14 and §15 of `docs/measurements.md` are what this produces.

## Publish host settings

The Slot publishes its Gateway by opening an outbound SSH reverse tunnel to the publish host.
`cpaa` runs on that host, because the forward binds to its loopback. Settings:

| Setting | Kind | Meaning |
|---|---|---|
| `TUXPOOL_RELAY_HOST` | variable | The publish host a runner can reach. Blank means no tunnel. |
| `TUXPOOL_RELAY_USER` | variable | The account that owns the reverse forward. |
| `TUXPOOL_RELAY_PORT` | variable | That account's SSH port. Blank means 22. |
| `TUXPOOL_RELAY_SSH_KEY` | secret | The private key, whose public half is in that account's `authorized_keys`. |
| `TUXPOOL_RELAY_TOKEN` | secret | Route registration at the Gateway relay. It is not a Lease or Pool credential. |
| `TUXPOOL_LEASE_SECRET` | secret | The Lease signing key. Blank starts no Gateway and publishes no address. |

The host needs `AllowTcpForwarding remote`, and the key should carry `no-pty` at least. The
runner asks for a loopback forward with `GatewayPorts=no`, so the published port is never
reachable from another machine.

## Dispatch

```bash
gh workflow run live-slot.yml --ref <branch> \
  -f roots=3 -f branch=2 -f holdMinutes=10 -f rotateBelow=250
```

`--ref` is the branch that carries the code under test. The workflow is checked in, so any
branch that has it can dispatch it; a run started on a feature branch recycles onto that same
feature branch.

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `roots` | `"3"` | Root exits to buy from this run's egress Bucket. |
| `branch` | `"2"` | Children per Root. |
| `country` | `"US"` | Exit country, passed as `--country`. |
| `holdMinutes` | `"10"` | Minutes to hold the forest in one Cycle. |
| `probeIntervalMs` | `"30000"` | Probe held exits every N ms. |
| `rotateBelow` | `"250"` | End the Cycle when the own Bucket is dry and fewer than N exits are leasable. `250` is above the maximum forest (20 Roots × 11 exits), so the default means "rotate whenever the own Bucket is dry", whatever the tree size. A lower value (e.g. `1`) keeps holding a dry Bucket instead, which is the cadence arm §15 records. |
| `cycle` | `"1"` | Cycle number in the chain; the Recycle step increments it. Leave it alone when dispatching. |
| `maxCycles` | `"2"` | Last Cycle in the chain. A dispatch recycles itself up to this many Cycles, each on a fresh runner and a fresh egress. |

## What the run does

- One Slot on `ubuntu-latest`, one real egress Bucket, **no pool connection**: it sets no
  `TUXPOOL_POOL_URL` / `TUXPOOL_POOL_TOKEN`, so there is no shared dedupe, no cockpit channel
  and no production state touched. It also sets no `TUXPOOL_LEASE_SECRET`, so no Gateway
  starts and the run proves only the forest, not the data plane.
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
