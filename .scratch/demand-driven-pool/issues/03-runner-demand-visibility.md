# 03: Demand visibility in the slot runner

**What to build:** Prefactor only. The slot runner's observable state carries current consumer demand and current leasable exit count through the existing pool reporting path, so later growth decisions can compare demand against supply inside the runner. No buying behaviour changes in this ticket: startup shape, refill triggers, and rotation behave exactly as today while the new state is plumbed and visible.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Runner state exposes current demand and leasable counts, updated whenever pool reports arrive.
- [x] Tests can inject a demand change and observe the runner's demand-exceeds-leasable condition change, with no purchase behaviour attached.
- [x] Startup shape, refill, probe, and rotation behaviour are unchanged; existing runner suites pass.
- [x] No floor, growth, or bucket-gate changes land in this ticket.

## Comments

Resolved on branch `demand-driven-pool/03-runner-demand-visibility` (commit b147c0a0, merged into `demand-driven-pool-integration` at f6b95434; review fixes at ee445b80).

Checks: tuxpool gates passed: npm run check:issues, npm run lint, targeted runner/edge/bucket/rotation suites, npm test 1093/1093.
