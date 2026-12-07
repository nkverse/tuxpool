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

**Status:** resolved

- [x] `npm test`: `K` consecutive **metered** purchases that yield no unique live Exit (duplicate held by a live owner, shadowed, or dead on arrival) stop further spending on that Bucket until the cooldown elapses; then a unique Exit is bought.
- [x] `npm test`: an unmetered repeat-by-IP (the paying Bucket's last issued address, no counter movement) does not advance the streak, does not charge the Change ledger, and is retried after the quiet window; the next metered buy succeeds.
- [x] `npm test`: a unique live Exit between empty purchases resets the streak, so the Bucket is not marked saturated.
- [x] `npm test`: two Children under one Root do not issue a Change inside the Bucket's quiet window, and a Root purchase does not inherit a Child's clock on a different Bucket.
- [x] `npm test`: a `limit` reply marks the Bucket exhausted, not saturated, and no retry is attempted until reset; a `limit` answered while allowance remains is still retried as a throttle.
- [x] `npm test`: a registry-shadowed purchase is unregistered immediately and counts as a metered-empty purchase.
- [x] `npm test`: a duplicate that displaces a dead holder is accepted and does not count as empty.
- [x] `npm test`: while every Bucket is saturated, the Slot stays `holding`, spends nothing, and resumes after the cooldown; the report carries the supply state, the metered-empty count and the Changes spent on empty purchases.
- [x] `npm test`: the home Bucket's saturation does not block a productive Root Bucket, and one saturated Root Bucket does not block the others.
- [x] `docs/measurements.md` §13 is cited when fixing `K`, the cooldown and the metered-empty definition; any contradiction is recorded there and in the spec's Further Notes.
- [x] `npm run lint` and `npm run check:issues` pass.

## Comments

- Measurement (§13) overturned the original duplicate-streak premise: every metered Change returned
  a distinct IP (10/10), and every repeat was an unmetered answer for an unchanged Bucket. The stop
  rule therefore strikes on metered empties and leaves repeats to pacing.
- Branch: `ticket/supply-refill-03`
- Commit: `606fda31` (code and tests), `067cafc0` (throttle/exhaustion correctness fixes); the
  issue/docs evidence is the commit that closes this ticket.
- `npm test` — 538/538 pass (37 in `src/supply.test.ts` + `src/runner.test.ts`).
- `npm run lint` — pass (typecheck, worker typecheck, web typecheck, test tsconfig, knip).
- `npm run check:issues` — pass.
- `src/supply.ts` — `SupplyTracker`, one instance per slot, shared by every builder. Per-key API:
  `canSpend`, `state` (`filling` | `saturated` | `exhausted`), `noteMeteredEmpty`, `noteProductive`,
  `noteExhausted`, `lastIssued`/`noteIssued`, `lastChangeAt`/`noteChange`, `paceDelayMs`, `summary`.
  Defaults live only here: `DEFAULT_SATURATION_STRIKES = 3`,
  `DEFAULT_SATURATION_COOLDOWN_MS = 300_000`. `SlotOptions.saturationStrikes` /
  `SlotOptions.saturationCooldownMs` override them; `scripts/runner.mts` reads
  `TUXPOOL_SATURATION_STRIKES` / `TUXPOOL_SATURATION_COOLDOWN_MS`.
- `changeAllowance`/`ChangeLedger` gained in-flight reservations (`reserve`, `release`, `commit`).
  Charging only metered Changes removed the old pre-request debit, and two concurrent Children would
  then both pass the allowance gate and overspend; the reservation restores the gate without charging
  an unmetered reply. Existing budget tests still pass.
- `TreeOptions.supplyConfirmedBySettlement` lets the runner defer the "productive" reset to registry
  settlement, because otherwise a shadowed refill Root would reset the very streak it just earned.
  Reports are also published after each refill purchase so the saturated state is visible without
  waiting for the 30 s heartbeat; the payload shape is unchanged.
- New slot-seam tests in `src/runner.test.ts`: "K shadowed purchases saturate home, the slot holds,
  and it resumes after the cooldown", "an unmetered repeat-by-IP is retried after the quiet window
  without charging the ledger", "a unique live Exit between empty purchases resets the streak",
  "two children under one Root are spaced by that Root Bucket's quiet window", "a Root purchase does
  not inherit a Child's clock on a different Bucket", "a limit on the Bucket's last Change is
  retried and the next metered reply buys the Child", "a limit on every retry exhausts a Bucket with
  allowance, so a later replacement asks nothing", "not-available with allowance marks the Bucket
  exhausted, so a later replacement asks nothing", "a limit answered while allowance remains is
  retried as a throttle, not exhausted", "a duplicate that replaces a dead holder is accepted and is not an empty
  purchase", "one saturated Root Bucket does not block another Root's child replacement", "home
  saturation leaves a productive Root Bucket able to replace its dead Child".
- New tracker tests in `src/supply.test.ts`: "K consecutive metered empties saturate a Bucket until
  the cooldown elapses", "a productive exit resets the streak and clears the cooldown", "exhaustion
  is distinct from saturation and outlives the cooldown", "unmoved requests are not strikes",
  "summary aggregates empty Changes and reports the shared state", "every reachable Bucket exhausted
  reports exhausted, not saturated", "one saturated or exhausted Bucket does not block another", "the
  pacing clock is the Bucket's, and pacing is per key", "the defaults live in the tracker".
- Final throttle/exhaustion rule: read the Bucket's allowance *before* the request's reservation, so
  a `limit` on the last Change is retried as a throttle; if the relay answers `limit` again after the
  `retries` budget, the relay is the authority and the Bucket is exhausted. `not-available`,
  `not-entitled` and `exit-unavailable …_AND_YOU_HAVE_REACHED_LIMITS` exhaust the Bucket
  unconditionally, even while the ledger still shows allowance; `exit-unavailable` without
  `limitReached` is about that exit only. The slot seam observes exhaustion through the next spend
  attempt on the Bucket: a dead Child's replacement makes no change request, and a refusal with
  allowance left (`not-available`) likewise gets no retry and no later request.
