# 05: Spent-bucket gate relaxation

**What to build:** A slot may start on a partially spent bucket when its remaining allowance is known positive. The gate changes from requiring an untouched bucket to requiring readable used and limit values with remaining (limit minus used) above zero, and the slot ledger seeds from that remaining allowance. Unknown used, unknown limit, or zero remaining still refuse fail-closed. Unmetered buckets keep today's untouched-entry condition. The relaxation ships behind a configuration flag and does not default on in this ticket.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Flag on: a bucket with readable positive remaining allowance starts a slot and spends against that remaining allowance only.
- [x] Unknown used, unknown limit, and zero remaining refuse exactly as today, including the fail-closed unreadable case.
- [x] Unmetered buckets retain the untouched-entry condition.
- [x] Flag off restores the untouched-only gate exactly as today.
- [x] Bucket unit tests cover the full predicate matrix; a runner startup test on a pre-spent fake bucket builds leasable exits.

## Comments

Resolved on branch `demand-driven-pool/05-spent-bucket-gate` (commit 77606089, merged into `demand-driven-pool-integration` at a8f19006; review fixes at ee445b80).

Checks: tuxpool gates passed: npm run check:issues, npm run lint, targeted bucket/runner suites, npm test 1093/1093. Flag defaults off; live proof is ticket 08.
