# 02: Campaign-sum worker concurrency

**What to build:** Raising a campaign's concurrency limit raises how many jobs actually run in parallel. The API periodically computes, per queue, the sum of effective limits over running campaigns (schedule and natural curve applied as today), clamps it to a configurable per-queue hard cap initially 20, and publishes it where the worker can poll it. The worker sets its live BullMQ concurrency at runtime without a restart, scales its pickup rate limiters with the target, and reports the live value in heartbeat. Form discovery stays fixed at 2. Behind a flag, worker concurrency stays fixed at today's values.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Per-queue target equals the sum of running campaigns' effective limits clamped to the configurable cap, and updates as campaigns start, stop, or schedules change.
- [ ] The worker applies a changed target at runtime with no restart; increases allow new pickups and decreases stop new pickups while active jobs finish.
- [ ] Heartbeat reports the live concurrency value, not the constructor value.
- [ ] Pickup limiters scale with the target preserving today's ratios, so at target 5 the lead and visit limits equal today's defaults.
- [ ] Form discovery concurrency remains 2 in all modes.
- [ ] Flag off restores fixed concurrency 5/5/2 with today's limiter defaults.
- [ ] Heartbeat readback tests assert sum computation, cap clamping, and live reporting.
