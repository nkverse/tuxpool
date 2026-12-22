# 05: Spent-bucket gate relaxation

**What to build:** A slot may start on a partially spent bucket when its remaining allowance is known positive. The gate changes from requiring an untouched bucket to requiring readable used and limit values with remaining (limit minus used) above zero, and the slot ledger seeds from that remaining allowance. Unknown used, unknown limit, or zero remaining still refuse fail-closed. Unmetered buckets keep today's untouched-entry condition. The relaxation ships behind a configuration flag and does not default on in this ticket.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Flag on: a bucket with readable positive remaining allowance starts a slot and spends against that remaining allowance only.
- [ ] Unknown used, unknown limit, and zero remaining refuse exactly as today, including the fail-closed unreadable case.
- [ ] Unmetered buckets retain the untouched-entry condition.
- [ ] Flag off restores the untouched-only gate exactly as today.
- [ ] Bucket unit tests cover the full predicate matrix; a runner startup test on a pre-spent fake bucket builds leasable exits.
