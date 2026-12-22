# 07: Job-side counters

**What to build:** CPAA emits the job half of the jobs-per-change measurement on its existing metrics and log surface: completed jobs attributed to the tuxpool lease they used, lease rows that expired without ever being allocated to a job, and acquisitions per completed job. Counting changes no dispatch, allocation, or leasing behaviour.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Each completed tuxpool job is counted against the lease it allocated at pickup.
- [ ] Lease rows expiring with no allocation are counted separately from rows ended by loss.
- [ ] Acquisitions per completed job is derivable from the emitted counters.
- [ ] Dispatch, pickup allocation, and wake behaviour are unchanged; existing pump and dispatch suites pass with added counter assertions.
