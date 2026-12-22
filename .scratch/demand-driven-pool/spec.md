# Demand-driven pool acquisition

**Status:** ready-for-agent

## Problem Statement

As an operator running campaigns through CPAA on tuxpool exits, I watch the pool spend its scarce Tuxler allowance building a full shape of exits at slot startup, while CPAA can only run a handful of jobs at once. Most acquired IPs therefore age out unused: quota is burned up front, on minute-scale lifetimes, for capacity no queued job can ever take. Raising campaign concurrency in the settings page does not raise how many jobs actually run, CPAA holds a fixed number of leases even when no work is waiting, and there is no measure of completed jobs per change spent to tell me whether any of this is efficient.

## Solution

Make acquisition follow demand instead of anticipating it. CPAA declares dynamic demand equal to the jobs that can actually start (queued jobs capped by free worker slots), raised at enqueue time so the existing dispatch stagger hides acquisition latency. Tuxpool builds only a minimal floor per slot, then buys one exit at a time only while demand exceeds leasable exits. Worker execution concurrency follows the sum of running campaigns' effective limits, clamped to a configurable hard cap, so available proxies are used in parallel before they die. A partially spent bucket may be reused when its remaining allowance is known, behind a flag proven by a live slot run. Jobs per change and idle-expired leases are counted so the improvement is measured, and both sides ship flag-gated so the old behaviour remains one flag away.

## User Stories

1. As a campaign operator, I want completed jobs per Tuxler change to be the measure of pool efficiency, so that quota spending is judged by work done rather than pool size.
2. As a campaign operator, I want tuxpool to buy an IP only when a job can start soon, so that changes are not spent on exits that die unused.
3. As a campaign operator, I want demand to drop to zero when no campaign work is waiting, so that idle periods burn no quota holding leases.
4. As a campaign operator, I want the first job after an idle period to start within about 15 seconds, so that cold acquisition is not felt as a stall.
5. As a campaign operator, I want later jobs in a burst to start as further IPs trickle in at pacing speed, so that a large demand is met progressively instead of failing outright.
6. As a campaign operator, I want the existing dispatch stagger kept, so that job starts stay spread as today while acquisition happens underneath the stagger.
7. As a campaign operator, I want raising a campaign's concurrency limit to raise how many of its jobs can run in parallel, so that the settings page number finally has execution meaning.
8. As a campaign operator, I want free worker slots from idle campaigns to serve my queued jobs, so that shared capacity is not stranded by strict per-campaign caps.
9. As a campaign operator, I want worker concurrency to follow schedule and natural-curve effective limits as they change during the day, so that execution matches the intended pacing at any hour.
10. As a campaign operator, I want queued jobs to keep allocating a fresh lease at pickup, so that no job holds an IP through stagger delays.
11. As a campaign operator, I want the lease-stored wake preserved, so that dispatch resumes the moment an exit becomes healthy.
12. As an operator, I want a hard configurable cap on total worker concurrency per queue, so that a sum of large campaign limits can never overload the worker host.
13. As an operator, I want pickup rate limiters to scale with the concurrency target, so that a stale limiter never silently becomes the throughput ceiling.
14. As an operator, I want form discovery concurrency unchanged, so that this redesign does not disturb unrelated work.
15. As a tuxpool operator, I want each slot to start from a minimal floor of one root and at most one child, so that a cycle with no demand costs almost no allowance.
16. As a tuxpool operator, I want growth beyond the floor to happen only while demand exceeds leasable exits, so that every change bought has a job waiting for it.
17. As a tuxpool operator, I want dead exits replaced only while demand is unmet, so that deaths in a surplus pool do not trigger needless purchases.
18. As a tuxpool operator, I want a slot on a partially spent bucket allowed to start when its remaining allowance is known to be positive, so that leftover daily allowance is used instead of discarded.
19. As a tuxpool operator, I want unknown or unreadable allowance to remain fail-closed, so that the relaxation can never spend against an unmeasured limit.
20. As a tuxpool operator, I want demand reductions to shed surplus leases and stop growth, so that falling need ends spending promptly.
21. As a tuxpool operator, I want bucket saturation cooldowns, exhaustion handling, and egress rotation preserved, so that a dry bucket still rotates to a fresh egress when demand is unmet.
22. As a tuxpool operator, I want early rotation decisions to account for demand being met, so that a healthy minimal slot is not recycled merely for having few roots.
23. As an operator, I want counters for jobs completed per change spent and leases expired unused, so that I can compare flag-off and flag-on periods and prove the redesign worked.
24. As an operator, I want both sides flag-gated and enabled in stages, so that any regression rolls back to static demand and proactive building by configuration alone.
25. As a developer, I want the quota window semantics unchanged, so that a change costs the same whenever it is bought and only its usable lifetime improves by buying late.
26. As a developer, I want depth-one trees, per-bucket pacing, and probe-based death detection preserved, so that this redesign changes when exits are bought, not how exits work.
27. As a campaign operator, I want mixed-provider and pinned jobs to keep their current lease behaviour, so that only tuxpool-only campaigns change.

## Implementation Decisions

- CPAA declares demand dynamically through the existing client demand interface instead of a static startup value. Demand for a pump equals queued jobs (including stagger-delayed jobs, since enqueue is the trigger) capped by free worker slots attributable to that owner's running campaigns, summed across lead and visit queues, and is zero when no runnable work waits.
- Demand is recomputed at enqueue, at pickup allocation, and when campaigns start, stop, or their effective limits change, so the declared value tracks runnable work rather than backlog size.
- Dispatch stagger is unchanged for tuxpool-only jobs. Raising demand at enqueue lets the stagger window hide acquisition and probing; allocation at pickup and the lease-stored wake are preserved as they are.
- Execution concurrency becomes campaign-driven as a shared pool. The API periodically computes, per queue, the sum of effective limits over running campaigns (schedule and natural curve applied as today), clamps it to a configurable per-queue hard cap initially 20, and publishes it for the worker. The worker polls that value and sets its BullMQ worker concurrency at runtime; heartbeat reporting reflects the live value rather than the constructor value.
- Pickup rate limiters scale with the current concurrency target, preserving today's ratio of limiter entries per slot per 10-second window, so the limiter remains a safety valve instead of becoming the ceiling at higher concurrency.
- Form discovery keeps its fixed concurrency of 2 and is outside the campaign sum.
- Tuxpool slot startup builds only a minimal floor: one root with a branch floor configurable between 0 and 1. The previous proactive full-shape defaults are replaced by this floor plus demand-driven growth, with existing hard caps retained as ceilings.
- Growth buys one exit at a time, alternating child purchases under roots with remaining allowance and new root trees from the home bucket as today, only while demand exceeds leasable exits. The check is re-evaluated after each purchase settles and on death and probe events, so replacements after deaths also obey the demand condition.
- Current demand must reach the slot runner through the existing pool-to-runner reporting path, since lease issuance already respects demand at the edge while building currently does not. Pool-level slot spawning stays demand-and-yield gated as today.
- The spent-bucket start gate relaxes from requiring an untouched bucket to allowing a start when remaining allowance is known positive (limit minus used, both readable). Unknown used, unknown limit, or zero remaining still refuse. Unmetered buckets keep today's untouched-entry condition. The relaxation ships behind a configuration flag.
- Counter instrumentation ships in the same change on both sides: completed jobs attributed per change spent, leases expired without use, and acquisitions per completed job, comparable between flag-off and flag-on periods.
- Rollout is flag-gated on both sides and enabled in stages. With flags off, CPAA returns to static demand and fixed worker concurrency, and tuxpool returns to proactive shape building and the untouched-bucket gate, by configuration alone.
- Preserved behaviour: depth-one trees, 5-second per-bucket pacing with a full reservoir for the first buy, child spawn concurrency, probe death after two definitive failures, saturation cooldowns, bucket exhaustion, lease expiry bounded by slot hold, surplus shedding on demand reduction, and the 30-minute slot hold.

## Testing Decisions

- Good tests assert externally observable behaviour only: leases issued or shed on a consumer socket, exits bought on a fake relay and counted per bucket, rows promoted healthy in the pump database, jobs enqueued unpinned, demand values declared by the client, and worker concurrency values reported through heartbeat capacity readback. Internal call counts are not asserted.
- Tuxpool edge behaviour is tested through the existing PoolObject fake-environment suite: demand changes produce leases up to demand, reductions shed newest surplus first, and no lease is issued while no exit is leasable.
- Tuxpool slot behaviour is tested through the existing FakeRelay runner suite: the minimal floor shape at startup, no growth while demand is met, one-at-a-time growth while demand exceeds leasable exits, no replacement purchase for a death in surplus, and root purchases charged only to the home bucket while child purchases charge only the root bucket.
- The bucket gate predicate is tested through the existing bucket unit suite, extended with the known-remaining-positive case alongside the preserved null and zero refusals.
- CPAA pump behaviour is tested through the existing fake-feed pump suite, extended so declared demand follows queued work and free slots through the client demand interface rather than a static startup value.
- CPAA dispatch behaviour is tested through the existing dispatch suite with real queues: enqueue raises demand for stagger-delayed jobs, jobs remain unpinned with allocation at pickup, and pool-empty dispatch still leaves items pending.
- Worker concurrency behaviour is tested through the existing heartbeat capacity readback seam: the computed sum, clamped to the hard cap, is what the worker reports and enforces as its live concurrency, with limiters scaled to match.
- The live slot run on a pre-spent egress is an acceptance experiment recorded in Further Notes, not an automated test: it must show a full slot forest yielding probe-healthy leasable exits on a bucket whose reset instant did not move.
- Tuxpool checks run `npm run check:issues`, `npm run lint`, targeted `node --import tsx --test src/runner.test.ts src/edge/pool-object.test.ts src/bucket.test.ts src/rotation.test.ts`, and full `npm test` (including the FakeRelay runner, PoolObject edge, bucket and rotation suites).
- CPAA checks run `pnpm build`, `bash scripts/check-mechanical.sh`, and package suites: `pnpm --filter @syntheflow/queue-contract test`, `pnpm --filter @syntheflow/proxy-providers test`, `scripts/run-db-tests.sh pnpm --filter @syntheflow/api test`, `scripts/run-db-tests.sh pnpm --filter @syntheflow/worker exec vitest run src/lifecycle`, and `pnpm --filter @syntheflow/worker exec vitest run src/heartbeat.test.ts` (plus the real-BullMQ concurrency test).

## Out of Scope

- Trees deeper than one level, and any change to how roots or children are dialled.
- Additional Tuxler accounts, device identity, or account-level rotation; the bucket remains the quota unit.
- Tuxler plan changes, daily allowance changes, and any change to the relay reset schedule.
- Raising the hard caps on roots, branch, or concurrent slots.
- Settings page redesign. The campaign concurrency limit keeps its current editing surface and seeding role; only its execution meaning changes.
- Removing or reshaping dispatch stagger, including for non-tuxpool providers.
- Pinned and mixed-provider job lease semantics.
- Multiple worker processes or replicas; the single-process worker assumption stays.
- Scaling form discovery.
- Procuring more egress IPs. Fresh egress scarcity is assumed until measured separately.

## Further Notes

- The evidence behind buying late: the quota window ends at a relay-announced reset instant, so buying early versus late costs the identical one change per distinct IP, while an exit's usable life is bounded by session health and the slot hold. Buying at time of use therefore maximizes remaining life at equal quota cost.
- Session-level measurements already show fresh sessions on a partially spent bucket buying distinct IPs down to the daily limit with zero refusals, alternating unmetered repeats with metered distinct IPs. The unproven part is full-forest slot yield on a reused bucket, which the flagged gate plus live slot run exists to prove before the relaxation defaults on.
- Measured cold-start components: first buy on a fresh bucket has no pacing wait, login takes roughly 2 seconds, a change returns in well under 2 seconds on the happy path, and one exit probe about 1 second. A branch-2 tree publishes in roughly 10 to 14 seconds happy path; CPAA probe-to-healthy latency is unmeasured and bounded by its probe timeout. Silence on a change costs a 30-second timeout, which alone can exceed the first-IP budget and is accepted as a tail case.
- Time to many IPs on a cold single slot is pacing-bound (5 seconds per bucket, serial root trees) and will exceed 15 seconds for large demand; the budget applies to the first usable IP, with the stagger spread absorbing the trickle.
- Accepted unknowns: fresh egress supply rate, worker host capacity at 20 concurrent browser jobs per queue, typical job durations, and CPAA probe latency. The hard cap is env-configurable so the first value can be corrected from load observation without a release.
- Ownership of the measurement contract: jobs per change joins CPAA completed jobs to tuxpool changes spent within the same bucket-day windows; the flag-off versus flag-on comparison during staged rollout is the acceptance evidence for keeping the redesign.
