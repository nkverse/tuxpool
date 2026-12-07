# 01: End the Cycle when the runner's own Bucket is spent and the pool is below shape

**What to build:** A Slot stops holding when it can no longer grow. The rotation decision reads the
runner's own Bucket — the one named by its egress IP, and the only source of new Roots — and asks a
single question on every hold tick: is that Bucket dry, and is the pool smaller than the shape the
operator asked for? When both are true the Cycle ends through the normal end-of-Slot path, the
registry is released, the report is published, and the workflow recycles into a fresh runner with a
fresh egress IP and a fresh Bucket. A dry Bucket with a large productive pool keeps holding and
growing Children.

Dry means the Bucket's Allowance ledger reads zero, or the relay refused the Bucket itself (`limit`
after throttle retries, `not-available`, `not-entitled`, `exit-unavailable` with limits). An
unmetered Bucket is never dry, and a relay reset announced before the hold ends reopens the Bucket
instead of rotating. Below shape means fewer **leasable** Exits than `rotateBelow`, which defaults to
the configured `roots` and is clamped to `0..1000`, overridable through the runner environment.
`drain` still finishes its hold and `stop` still wins. The rotation log line names the Bucket state,
the leasable count and the threshold, so a live run explains itself.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `npm test`: a Slot whose own Bucket ledger reads zero, holding one leasable Exit with `roots: 3`, ends its hold within a tick with reason `budget-exhausted` and `recycle: true`, and the relay receives no further Change request.
- [ ] `npm test`: the same spent Bucket with a leasable count at the threshold holds until `holdMinutes`; the assertion is elapsed hold time, because the final reason is `budget-exhausted` in this case too.
- [ ] `npm test`: every reachable Bucket spent with zero leasable Exits ends the hold immediately with `budget-exhausted`, with no special case beyond the threshold.
- [ ] `npm test`: a relay refusal of the Bucket itself (`limit` after throttle retries, `not-available`, `not-entitled`, `exit-unavailable` with limits) counts as dry on the next tick, while a `limit` answered with Allowance still left is retried as a throttle.
- [ ] `npm test`: an unmetered Bucket with a below-threshold pool holds its full time and is never treated as spent.
- [ ] `npm test`: a relay reset announced before the hold ends reopens the Bucket, so the Slot keeps holding and buying instead of rotating.
- [ ] `npm test`: `rotateBelow: 0` disables rotation, `1` rotates only on an empty pool, a value above the maximum forest size rotates whenever the Bucket is dry, and a bad environment value clamps into `0..1000` instead of rotating every tick.
- [ ] `npm test`: `drain` with a spent Bucket and a below-threshold pool finishes the hold with `drained` and no rotation-driven recycle; `stop` during such a hold returns `stop-requested` with `recycle: false`.
- [ ] `npm test`: the rotation log line names the Bucket state, the leasable count and the threshold.
- [ ] `npm test`: the decision runs after the tick's purchases settle, so a refill that spends the last Change rotates in the same tick and the spent Change is reported in `changesSpent` rather than lost.
- [ ] `npm run lint` and `npm run check:issues` pass.
