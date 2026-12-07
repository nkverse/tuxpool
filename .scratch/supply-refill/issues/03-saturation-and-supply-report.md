# 03: Stop refilling a saturated Bucket and report supply

**What to build:** A Bucket stops spending once Tuxler is charging for purchases that yield nothing.
After `K` consecutive **metered empty** purchases (default 3) the Bucket is saturated for a cooldown
(default 5 minutes); a unique live Exit resets the streak, and after the cooldown the refiller tries
again. A relay `limit`, `not-available` or `not-entitled` reply marks the Bucket exhausted with no
retry until reset. An unmetered repeat-by-IP — the relay answering an unchanged Bucket with the exit
it just delivered — is retried after the Bucket's quiet window, does not advance the streak and does
not charge the Change ledger. Changes are paced per paying Bucket, not per node. The Slot keeps
holding and reports whether supply is `filling`, `saturated` or `exhausted`, plus the metered-empty
count and the Changes spent on empty purchases.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] `npm test`: `K` consecutive **metered** purchases that yield no unique live Exit (duplicate held by a live owner, shadowed, or dead on arrival) stop further spending on that Bucket until the cooldown elapses; then a unique Exit is bought.
- [ ] `npm test`: an unmetered repeat-by-IP (the paying Bucket's last issued address, no counter movement) does not advance the streak, does not charge the Change ledger, and is retried after the quiet window; the next metered buy succeeds.
- [ ] `npm test`: a unique live Exit between empty purchases resets the streak, so the Bucket is not marked saturated.
- [ ] `npm test`: two Children under one Root do not issue a Change inside the Bucket's quiet window, and a Root purchase does not inherit a Child's clock on a different Bucket.
- [ ] `npm test`: a `limit` reply marks the Bucket exhausted, not saturated, and no retry is attempted until reset; a `limit` answered while allowance remains is still retried as a throttle.
- [ ] `npm test`: a registry-shadowed purchase is unregistered immediately and counts as a metered-empty purchase.
- [ ] `npm test`: a duplicate that displaces a dead holder is accepted and does not count as empty.
- [ ] `npm test`: while every Bucket is saturated, the Slot stays `holding`, spends nothing, and resumes after the cooldown; the report carries the supply state, the metered-empty count and the Changes spent on empty purchases.
- [ ] `npm test`: the home Bucket's saturation does not block a productive Root Bucket, and one saturated Root Bucket does not block the others.
- [ ] `docs/measurements.md` §13 is cited when fixing `K`, the cooldown and the metered-empty definition; any contradiction is recorded there and in the spec's Further Notes.
- [ ] `npm run lint` and `npm run check:issues` pass.

## Comments

- Measurement (§13) overturned the original duplicate-streak premise: every metered Change returned
  a distinct IP (10/10), and every repeat was an unmetered answer for an unchanged Bucket. The stop
  rule therefore strikes on metered empties and leaves repeats to pacing.
