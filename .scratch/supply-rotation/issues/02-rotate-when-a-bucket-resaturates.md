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

**Status:** resolved

- [x] `npm test`: the supply tracker reports how many cooldowns a Bucket has entered; the figure increments once per cooldown actually started, not once per metered-empty purchase.
- [x] `npm test`: the figure does not increment while a cooldown is merely running, and it is per Bucket key so the runner's own Bucket and a Root Bucket never share a count.
- [x] `npm test`: a Bucket in its first cooldown with a below-threshold pool is not dry — the Slot holds, spends nothing, and buys again once the cooldown elapses.
- [x] `npm test`: a metered-empty purchase after that cooldown with a below-threshold pool ends the Cycle with `budget-exhausted` and `recycle: true`, while the same purchase with the pool at the threshold keeps holding.
- [x] `npm test`: an expired cooldown alone rotates nothing; only a post-cooldown metered-empty purchase makes the Bucket dry.
- [x] `npm test`: a cooldown that would end after `holdMinutes` rotates the Cycle immediately, and no other first-cooldown case does.
- [x] `npm run lint` and `npm run check:issues` pass.

## Comments

- Branch: `ticket/supply-rotation-02`, based on `feat/supply-rotation` at `83eb6c08`.
- Implementation: `f6ecfa26` — `feat(supply-rotation): rotate when a Bucket re-saturates`.
- `SupplyTracker` now records `cooldownsUsed` per Bucket key: it moves once when
  `noteMeteredEmpty` crosses `strikes` and the Bucket is not already saturated. A note while the
  cooldown runs neither restarts nor recounts it, and a productive purchase clears the streak and
  the cooldown but leaves the cumulative count. `cooldownEnd(key, now)` exposes the running
  cooldown's end and returns `0` once it has elapsed.
- `RotationInput` now takes `cooldownsUsed`, `cooldownEndsAt`, `holdEndsAt` and `now`; the module
  still reads no clock and owns no supply state. Dry is `exhausted`, `cooldownsUsed >= 2`, or a
  `saturated` Bucket whose cooldown ends after the hold. A first cooldown that fits is not dry; an
  expired first cooldown alone is not dry. The threshold, `rotateBelow: 0` and drain rules are
  unchanged.
- The hold loop passes the figures from the one supply tracker into the per-tick decision and logs
  the condition as `exhausted`, `re-saturated` or `cooldown outlasts hold` beside the leasable count
  and the threshold. No recycle reason, protocol or slot-state change.
- Checks (Node 22.23.2):
  - `npm test` — 596 tests, 596 pass, 0 fail. New coverage: the cooldown count and end in
    `src/supply.test.ts`; the first-cooldown, re-saturation, expired-cooldown and
    cooldown-outlasts-hold rows in `src/rotation.test.ts`; and five slot-seam cases in
    `src/runner.test.ts` (first cooldown holds and resumes, re-saturation below the threshold
    recycles, the same re-saturation at the threshold holds, an expired cooldown alone holds, a
    cooldown outlasting the hold rotates at once).
  - `npm run lint` — pass (`tsc`, web typecheck, test typecheck, knip).
  - `npm run check:issues` — pass.
- Watch item: the cooldown count is deliberately cumulative for the Slot, so a productive recovery
  does not reset it. A later cooldown after a healthy stretch still counts as the second and makes
  the Bucket dry, which is the spec's "two cooldowns used" reading rather than "two consecutive".
- Review note (`.scratch/supply-rotation` review pass, `e4cc8d81`): the cumulative counter above was
  wrong against the spec table — "Filling, or productive | healthy | not dry" (spec:167) and story 8.
  `SupplyTracker.noteProductive` now resets `cooldownsUsed` to zero, so a productive purchase ends the
  episode, and `decideRotation` requires the Bucket to be currently `saturated` for re-saturation to
  be dry. A Bucket that recovers productively therefore holds on a later dip, and a first saturation
  after a productive stretch gets its cooldown rather than rotating. The watch item above is
  superseded.
