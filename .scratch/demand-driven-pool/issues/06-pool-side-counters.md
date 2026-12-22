# 06: Pool-side counters

**What to build:** Tuxpool emits the pool half of the jobs-per-change measurement on its existing log and report surface: changes spent per bucket per day window, exits acquired, leases issued, leases that reached expiry while still held, and leases ended by demand reduction. Counting is always on and changes no allocation, building, or leasing behaviour.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Per bucket-day changes spent and acquisitions are emitted with bucket attribution.
- [x] Lease counters distinguish issued, expired while held, ended by demand reduction, and ended by loss.
- [x] Counters are observable in runner and edge reporting without new external surfaces.
- [x] Allocation, building, and leasing behaviour is unchanged; existing edge and runner suites pass with added counter assertions.

## Comments

Resolved on branch `demand-driven-pool/06-pool-side-counters` (commit 45f91551, merged into `demand-driven-pool-integration` at f0b8ab24; review fixes at ee445b80).

Checks: tuxpool gates passed: npm run check:issues, npm run lint, targeted edge/runner/rotation suites, npm test 1093/1093.
