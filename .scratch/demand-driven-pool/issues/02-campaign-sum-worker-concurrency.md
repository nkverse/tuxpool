# 02: Campaign-sum worker concurrency

**What to build:** Raising a campaign's concurrency limit raises how many jobs actually run in parallel. The API periodically computes, per queue, the sum of effective limits over running campaigns (schedule and natural curve applied as today), clamps it to a configurable per-queue hard cap initially 20, and publishes it where the worker can poll it. The worker sets its live BullMQ concurrency at runtime without a restart, scales its pickup rate limiters with the target, and reports the live value in heartbeat. Form discovery stays fixed at 2. Behind a flag, worker concurrency stays fixed at today's values.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Per-queue target equals the sum of running campaigns' effective limits clamped to the configurable cap, and updates as campaigns start, stop, or schedules change.
- [x] The worker applies a changed target at runtime with no restart; increases allow new pickups and decreases stop new pickups while active jobs finish.
- [x] Heartbeat reports the live concurrency value, not the constructor value.
- [x] Pickup limiters scale with the target preserving today's ratios, so at target 5 the lead and visit limits equal today's defaults.
- [x] Form discovery concurrency remains 2 in all modes.
- [x] Flag off restores fixed concurrency 5/5/2 with today's limiter defaults.
- [x] Heartbeat readback tests assert sum computation, cap clamping, and live reporting.

## Comments

Resolved on branch `demand-driven-pool/02-campaign-sum-concurrency` (commit 48de7b11, merged into `demand-driven-pool-integration` at 74515d90; review fixes at 49bc0cf3).

Checks: CPAA gates passed: db generate and push, check-mechanical.sh, web eslint, pnpm build, queue-contract 27/27, proxy-providers 205/205, api 638/638, worker lifecycle 159/159, worker heartbeat 8/8, real-BullMQ concurrency test 1/1.
