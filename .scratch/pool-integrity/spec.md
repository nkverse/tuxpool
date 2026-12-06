# Pool capacity and exit integrity

Status: ready-for-human

Related: ADR-0001 §3–§4, `docs/measurements.md` §2 and §9, `README.md` "Runner model", `GLOSSARY.md`.

Code complete; the remaining human gate is the deploy and the live `npm run prod:check` against schema 3.

## Problem Statement

The pool under-delivers in three independent ways, and each one looks like the others from the
cockpit.

**Capacity is capped.** `roots` is documented as the number of root exits a runner buys from its
own bucket, with each root becoming a new bucket for its `branch` children. The runner instead
seeds one budget from the home bucket and charges every node to it, so `roots: 10, branch: 5`
stops at about 10 changes. The live object shows the shape: `changesSpent: 10`, `allowance: 0`,
`leasable: 0`, config `roots: 10, branch: 5`. The operator sees a pool that never reaches the
documented yield, and recycling is the only way to get more changes.

**Held exits are never re-checked.** The hold loop sleeps, applies commands and heartbeats the
registry. It does not probe the exit's data path, and it re-registers every exit as `live: true`.
An exit that dies at minute 3 can stay leased and listed until the hold ends. Shortening
`holdMinutes` only shortens the window; it does not detect death, and it throws away healthy
exits.

**US is a registry country, not a live egress.** The runner rejects a change reply whose
two-letter country differs, and rejects an IP whose Team Cymru origin country differs. That is
allocation country. It does not prove where traffic actually exits, and the Durable Object's
`/v1/register` trusts any writer, so a non-US record can still appear in the Exits table. The
cockpit's slot country is the requested country, which makes the mismatch harder to see.

## Solution

Three changes, in dependency order.

1. **Per-bucket change accounting.** The home bucket pays only for root acquisitions. A root's
   exit is its own bucket, and its children spend that bucket. A child's parent's bucket is the
   only budget it charges. `allowance` becomes the total remaining across the home bucket and
   every known bucket; `changesSpent` stays the total across all buckets. `rotate` is gated on
   the target exit's parent bucket.
2. **An active exit probe.** Every exit is probed through its own tunnel to a configurable HTTP
   geo endpoint. A probe passes only when the endpoint sees the exit's IP and the requested
   country. Builds wait for the first probe; during hold each exit is probed every 60 seconds.
   Two consecutive failures retire the exit; if its parent bucket still has allowance, a
   replacement is bought under the same parent, otherwise the exit is dropped. `live` means
   probe-passed, not merely runner-reported.
3. **A country boundary.** `/v1/register` refuses an exit whose relay claim, registry country or
   probe country differs from the slot's requested country when that country is a two-letter
   code. `any` and unknown requests accept any country, but still require a passing probe before
   the exit is live. Records carry the relay, registry and probed country plus the last probe
   time, and the cockpit shows the verification.

## User Stories

1. As an operator, I want `roots: 10, branch: 5` to yield up to ten root buckets and up to fifty
   leasable children from one ten-change home bucket, so the numbers in the start popover mean
   what the README says.
2. As an operator, I want the slot's allowance to be the total changes left across its buckets,
   so I do not see `0` while root buckets still have changes.
3. As an operator, I want a dead exit to disappear or be replaced within two probe intervals, so
   holding an exit is not the same as holding a dead address.
4. As an operator, I want an exit's country verified by traffic through the exit, not only by an
   IP registry, so a US-requested exit cannot silently serve another country.
5. As an operator, I want a non-US exit refused at the registry boundary for a US slot, so a
   second writer cannot put one in the pool.
6. As an operator, I want the Exits table and inspector to show the relay, registry and probed
   country and whether the exit is verified, so I can tell a claim from evidence.
7. As a pool maintainer, I want the probe endpoint and cadence configurable, so I can use a
   self-hosted geo service when the free one rate-limits.

## Implementation Decisions

### Change accounting

- The runner's own bucket is the **home** budget. Only depth-0 acquisitions (roots) decrement it.
- Each node's exit is the bucket for its direct children. When the first child session opens, read
  `changesRemaining(session.snapshot().account)` and seed the parent's bucket. An unmetered or
  unknown account leaves the bucket `null`; the relay's `LIMITS` reply is then the only limit.
- A child acquisition decrements its parent's bucket. A zero parent bucket marks the remaining
  children `budget-exhausted`; other roots continue while home has allowance.
- `RunnerReport.allowance` is the total remaining across home and every known bucket; `null` only
  when the account is unmetered. The wire shape does not change.
- `rotate` uses the target exit's parent bucket. A root has no parent; a root rotate is gated on
  the home budget.

### Probe

- `EXIT_PROBE_URL` defaults to `http://ipwho.is/`. The probe is a plain HTTP `GET` through the
  exit's own tunnel, with a five-second timeout.
- Pass = HTTP 200, JSON with `success: true`, `ip` equal to the node's exit IP, and
  `country_code` equal to the requested country. `any` skips the country comparison but still
  requires a live response and the expected IP.
- The first probe is awaited before the node is marked ready. A failed first probe is treated
  like a rejected change: retry within the change retry count, then dead.
- During hold, probe every 60 seconds (configurable), at most four at once. Two consecutive
  failures retire the node. Replace under the same parent when the parent bucket has allowance;
  otherwise drop it.
- The probe is injected in tests; no test touches the real endpoint.

### Country boundary

- `ExitRecord` gains `requestedCountry`, `registryCountry`, `probedCountry`, `probedIp`,
  `probeOk`, `lastProbeAt`, `probeExpiresAt` and `probeFailure`. Existing stored records load
  with `null`/`false`. The runner computes `probeExpiresAt` as two probe intervals after the last
  attempt, so the Durable Object does not have to guess the runner's cadence.
- `/v1/register` derives the requested country from the record, falling back to the slot view's
  `country`. A two-letter request requires the relay claim, registry country and (when present)
  probed country to match; otherwise it refuses with a clear reason and stores nothing.
- `live` is true only while `probeOk` and `probeExpiresAt` is in the future. Runner heartbeats
  still refresh `lastSeen`; they do not make an unprobed or expired exit live.
- `SNAPSHOT_SCHEMA` becomes 3.

### Cockpit

- The Exits table keeps its columns and adds a verification state. The inspector shows relay,
  registry and probed country, the last probe time and the failure reason.
- The Slots summary keeps `allowance`, now meaning the total across buckets.

## Testing Decisions

- `src/tree.test.ts` (or a new `src/runner.test.ts`) uses `FakeRelay` for the bucket accounting:
  10 roots × 5 children, 60 changes, 50 leasable, total allowance 50.
- A parent-bucket exhaustion test proves the remaining children stop without stopping other roots.
- The probe tests inject a fake probe: a US result verifies; a non-US result does not; two
  failures replace when allowance exists and drop when it does not.
- `src/edge/pool-object.test.ts` proves the register boundary: a US slot refuses a DE record and
  stores nothing; an `any` slot accepts it but leaves it unverified.
- `scripts/edge-check.mts` proves the wire fields and the probe-gated `live` over HTTP/WebSocket.
- `npm run e2e:browser` proves the Exits table shows the verified state and the three country
  values for a real record.

## Out of Scope

- The consumer lease/SOCKS path; the new tree runner registers exits but does not yet serve them.
- Automatic replacement beyond the parent bucket's allowance.
- Paid geo endpoints, API keys or billing; the endpoint is configurable but the default is free.
- Browser-side probing; the runner is the only prober.

## Further Notes

- The default free endpoints rate-limit. Fifty exits probed every minute is 50 requests per minute;
  make the interval configurable and prefer a self-hosted endpoint for large pools.
- The probe adds a real external dependency to the runner. A probe outage must not kill the
  forest: two failures retire an exit, but a probe that cannot reach the endpoint at all should
  be reported and retried, not treated as proof that every exit is dead.
