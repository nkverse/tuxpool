# 07: Job-side counters

**What to build:** CPAA emits the job half of the jobs-per-change measurement on its existing metrics and log surface: completed jobs attributed to the tuxpool lease they used, lease rows that expired without ever being allocated to a job, and acquisitions per completed job. Counting changes no dispatch, allocation, or leasing behaviour.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Each completed tuxpool job is counted against the lease it allocated at pickup.
- [x] Lease rows expiring with no allocation are counted separately from rows ended by loss.
- [x] Acquisitions per completed job is derivable from the emitted counters.
- [x] Dispatch, pickup allocation, and wake behaviour are unchanged; existing pump and dispatch suites pass with added counter assertions.

## Comments

Resolved on branch `demand-driven-pool/07-job-side-counters` (commit 2fab09cc, merged into `demand-driven-pool-integration` at 64018f5a; review fixes at 49bc0cf3).

Checks: CPAA gates passed: db generate and push, check-mechanical.sh, web eslint, pnpm build, proxy-providers 205/205, worker lifecycle 159/159, api dispatch suite 33/33.
