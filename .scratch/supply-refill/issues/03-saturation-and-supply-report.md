# 03: Stop refilling a saturated Bucket and report supply

**What to build:** Each Bucket stops spending once Tuxler is only returning duplicates. After `K` consecutive empty purchases (default 3) the Bucket is saturated for a cooldown (default 5 minutes); a unique live Exit resets the streak, and after the cooldown the refiller tries again. A relay `limit`, `not-available` or `not-entitled` reply marks the Bucket exhausted with no retry until reset. The Slot keeps holding and reports whether supply is `filling`, `saturated` or `exhausted`, plus the Changes spent on empty purchases. A registry-shadowed purchase is unregistered immediately and counts toward the streak.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] `npm test`: the fake relay returns `K` duplicate IPs in a row; no further Change is spent on that Bucket until the cooldown elapses, then a unique Exit is bought.
- [ ] `npm test`: a unique live Exit between duplicates resets the streak, so the Bucket is not marked saturated.
- [ ] `npm test`: a `limit` reply marks the Bucket exhausted, not saturated, and no retry is attempted until reset.
- [ ] `npm test`: a registry-shadowed purchase is unregistered immediately and counts as an empty purchase.
- [ ] `npm test`: a duplicate that displaces a dead holder is accepted and does not count as empty.
- [ ] `npm test`: while every Bucket is saturated, the Slot stays `holding`, spends nothing, and resumes after the cooldown; the report carries the supply state and duplicate counts.
- [ ] `npm test`: one saturated Root Bucket does not block the others, and home Bucket saturation is independent of Root Buckets.
- [ ] The measured duplicate rate from ticket 01 is cited when choosing `K` and the cooldown; contradictions are recorded in `docs/measurements.md`.
- [ ] `npm run lint` and `npm run check:issues` pass.
