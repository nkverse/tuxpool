# 06: Pool-side counters

**What to build:** Tuxpool emits the pool half of the jobs-per-change measurement on its existing log and report surface: changes spent per bucket per day window, exits acquired, leases issued, leases that reached expiry while still held, and leases ended by demand reduction. Counting is always on and changes no allocation, building, or leasing behaviour.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Per bucket-day changes spent and acquisitions are emitted with bucket attribution.
- [ ] Lease counters distinguish issued, expired while held, ended by demand reduction, and ended by loss.
- [ ] Counters are observable in runner and edge reporting without new external surfaces.
- [ ] Allocation, building, and leasing behaviour is unchanged; existing edge and runner suites pass with added counter assertions.
