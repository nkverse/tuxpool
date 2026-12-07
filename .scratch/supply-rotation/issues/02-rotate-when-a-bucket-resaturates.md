# 02: Treat re-saturation as dry, so a stuck Bucket rotates instead of idling

**What to build:** A Bucket that saturates once is given its cooldown and a fair second chance; a
Bucket that saturates again is treated as dry and the Slot rotates when its pool is below shape. The
supply tracker records how many cooldowns a Bucket has actually entered, one per cooldown started and
per Bucket key, and the rotation decision reads that figure rather than keeping its own count. A first
cooldown is never dry: the Slot holds, spends nothing, and resumes buying when the cooldown elapses.
Re-saturation is not a timer — it requires a metered-empty purchase made after the cooldown, so a
Bucket whose cooldown timer simply runs out is never mistaken for a stuck one. A cooldown that cannot
finish inside the remaining hold rotates immediately instead of waiting, and that deliberate exception
is the only case where a first cooldown rotates.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] `npm test`: the supply tracker reports how many cooldowns a Bucket has entered; the figure increments once per cooldown actually started, not once per metered-empty purchase.
- [ ] `npm test`: the figure does not increment while a cooldown is merely running, and it is per Bucket key so the runner's own Bucket and a Root Bucket never share a count.
- [ ] `npm test`: a Bucket in its first cooldown with a below-threshold pool is not dry — the Slot holds, spends nothing, and buys again once the cooldown elapses.
- [ ] `npm test`: a metered-empty purchase after that cooldown with a below-threshold pool ends the Cycle with `budget-exhausted` and `recycle: true`, while the same purchase with the pool at the threshold keeps holding.
- [ ] `npm test`: an expired cooldown alone rotates nothing; only a post-cooldown metered-empty purchase makes the Bucket dry.
- [ ] `npm test`: a cooldown that would end after `holdMinutes` rotates the Cycle immediately, and no other first-cooldown case does.
- [ ] `npm run lint` and `npm run check:issues` pass.
