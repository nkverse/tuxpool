# 04: Minimal floor and demand-gated growth

**What to build:** A tuxpool slot starts from a minimal floor (one root, branch floor configurable between 0 and 1) instead of building the full configured shape up front. It then buys one exit at a time only while demand exceeds leasable exits, rechecking after each purchase settles and on death and probe events. Child and root purchase order, per-bucket pacing, and bucket charging stay as today. A dead exit is replaced only if demand is unmet after its death. Early rotation no longer recycles a demand-met minimal slot merely for having few roots. Behind a flag, the previous proactive full-shape startup applies unchanged.

**Blocked by:** 03 (Demand visibility in the slot runner)

**Status:** resolved

- [x] Flag on: slot startup builds only the minimal floor; flag off: startup builds the previous proactive shape.
- [x] No exit is bought while demand is met; while demand exceeds leasable exits, purchases proceed one at a time until demand is met or allowance and supply stop them.
- [x] A death in surplus triggers no replacement purchase; a death leaving demand unmet does.
- [x] Root purchases charge only the home bucket and child purchases only the root bucket, with per-bucket pacing preserved.
- [x] A demand-met minimal slot is not rotated solely for low root count; a dry home bucket with unmet demand still rotates.
- [x] Fake-relay runner tests cover floor shape, no-growth when met, growth while unmet, and conditional replacement.

## Comments

Resolved on branch `demand-driven-pool/04-minimal-floor-demand-gated-growth` (commit 71a508a7, merged into `demand-driven-pool-integration` at 5bfa15c6; review fixes at ee445b80).

Checks: tuxpool gates passed: npm run check:issues, npm run lint, targeted runner/edge/bucket/rotation suites, npm test 1093/1093.
