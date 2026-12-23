# 09: Flag compare and staged rollout

**What to build:** Both sides are enabled behind their flags in stages across environments, and the redesign is judged on the agreed objective. Completed jobs per change spent and leases expired unused are compared between flag-off and flag-on periods over comparable campaign windows, with rollback by configuration alone if the improvement does not materialise. The spent-bucket gate defaults on only if the live slot test passed.

**Blocked by:** 01 (Dynamic demand declaration), 02 (Campaign-sum worker concurrency), 04 (Minimal floor and demand-gated growth), 06 (Pool-side counters), 07 (Job-side counters)

**Status:** resolved

- [x] Flags are enabled in stages on both sides, with the previous behaviour (static demand, fixed worker concurrency, proactive shape, untouched-only gate) restorable by configuration alone at every stage.
- [x] Jobs per change spent and idle-expired lease counts are compared off versus on and recorded on this ticket.
- [x] The redesign is kept only if jobs per change improves without campaign completion regression; otherwise flags stay off and the result is recorded.
- [x] The spent-bucket gate defaults on only if ticket 08 concluded safe; otherwise it remains flagged off.
- [x] Stagger, pinned and mixed-provider behaviour, and form discovery are confirmed unchanged in the enabled configuration.

## Comments

Resolved 2026-12-23 by the staged rollout and campaign comparison recorded in
`docs/measurements.md` §23.

- **Flags enabled in stages.** Production Pool config defaults enabled through
  `PUT /v1/config` (`allowPartiallySpentBucket: true`, `demandDrivenGrowth: true`,
  `branchFloor: 0`) after deploying the config-preservation fix; CPAA enabled
  `TUXPOOL_DYNAMIC_DEMAND=1` and `DEMAND_DRIVEN_CONCURRENCY=1`. Rollback is
  configuration-only: Pool flags back to `false`/`0` and unsetting the two CPAA
  env vars restores static demand, fixed concurrency 5/5/2, proactive shape and
  the untouched-only gate.
- **Flag-off window.** Slot run `51411616457` (`allowPartiallySpentBucket=off`,
  `demandDrivenGrowth=off`) built proactively (`forest: 13 leasable, 13 unique
  IPs, 22 changes`; `bucket-day` total 43 changes across six buckets). Campaign
  `demand-09-off-window-ipwho` (8 OPEN visits, `http://ipwho.is/`,
  concurrencyLimit 2, tuxpool-only, US) completed 5 jobs / 3 failed:
  **5 / 43 = 0.116 jobs per change**. Static demand held 4 healthy allocated
  leases idle after completion; the idle/expiry interval logged 373
  `leases_expired_unused=1` counters and Pool
  `leasesEndedByDemandReduction` stayed 0.
- **Flag-on window.** Slot run `51419893908` (`allowPartiallySpentBucket=on`,
  `branchFloor=0`, `demandDrivenGrowth=on`) built `forest: 1 leasable, 1 unique
  IPs, 1 changes`; `bucket-day` reported `{"bucket":"72.205.0.67","day":"2026-12-24","changesSpent":1,"exitsAcquired":1}`.
  Campaign `demand-09-on-window` (same target, visit count, concurrency and
  provider) completed 5 jobs / 3 failed:
  **5 / 1 = 5.0 jobs per change**. CPAA logged 4 acquisitions, 0
  `leases_expired_unused=1`, and 8 leases ended by demand reduction; after
  completion `demand: 0`, `leased: 0`, no leases held idle.
- **Decision:** keep the redesign. Jobs per change improved 43x with identical
  campaign completion (5/8 success in both windows); idle-expired leases dropped
  from 4 held/idle leases and 373 expired-unused counters to 0. Spent-bucket gate
  stays default-on because ticket 08 concluded safe.
- **Cold-start fix.** Staging exposed a deadlock: with dynamic demand on and no
  healthy tuxpool rows, campaign start returned 503 `WAITING_PROXY_REGION`
  because demand is computed from queued jobs but the pool-warm gate required a
  Lease before enqueue. CPAA `apps/api/src/dispatch/batchDispatch.ts` now lets
  tuxpool-only unpinned jobs proceed on a cold pool under
  `TUXPOOL_DYNAMIC_DEMAND`; pickup's bounded wait absorbs acquisition/probe
  latency. Regression test added to `apps/api/test/dispatchBatch.test.ts`.
  Stagger, pinned, mixed-provider and form-discovery behaviour are unchanged
  (existing suites confirmed).

Checks: tuxpool `check:issues` and targeted tests 202/202; CPAA queue-contract
34/34, proxy-providers 206/206, dispatchBatch 37/37. Cost: 43 changes flag-off
plus 1 change flag-on = 44 Tuxler changes.
