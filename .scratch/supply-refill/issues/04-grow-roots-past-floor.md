# 04: Grow Roots past the configured floor

**What to build:** A productive home Bucket buys additional Roots beyond the configured `roots` floor, each as a new Root tree with its Children, until the home Bucket is saturated or its Allowance is spent, bounded by the config maximum. A spent or exhausted home Bucket buys no more Roots. `stop` and `drain` interrupt a Root-buying pass, and the Slot still ends at `holdMinutes`.

**Blocked by:** 03

**Status:** resolved

- [x] `npm test`: `roots: 1` with a productive home Bucket buys a second Root and registers its Children.
- [x] `npm test`: Root growth stops after `K` metered-empty purchases on the home Bucket and resumes after the cooldown.
- [x] `npm test`: Root growth stops at the home Bucket's Allowance and at the config maximum.
- [x] `npm test`: a spent or exhausted home Bucket buys no Root.
- [x] `npm test`: `stop` and `drain` interrupt a Root-buying pass.
- [x] `npm run lint` and `npm run check:issues` pass.

## Comments

- Branch: `ticket/supply-refill-04`
- Commit: `566efce3` (code and tests); the issue/docs evidence is the commit that closes
  this ticket.
- `npm test` — 543/543 pass (33 in `src/runner.test.ts`, including the six new growth cases).
- `npm run lint` — pass (typecheck, worker typecheck, web typecheck, test tsconfig, knip).
- `npm run check:issues` — pass.
- Growth stop rule: after `applyCommands`, a pass buys a whole depth-1 Root tree while
  `purchases < REFILL_PASS_BUDGET (5)` **and** no `stop`/`drain` **and**
  `liveRootCount() < MAX_ROOTS (20)` **and** `ChangeLedger.homeRemaining > 0` **and**
  `SupplyTracker.canSpend("home")` (`filling`, so a saturated cooldown must have elapsed and
  an exhausted Bucket never qualifies). The condition is re-checked before every purchase, so
  commands are applied between buys and a spent, saturated, exhausted or capped home Bucket
  buys nothing. Growth continues on later probe sweeps; no new timer or state was added.
- `MAX_ROOTS = 20` is exported from `src/runner.ts`. `roots` is the starting floor and initial
  shape; it is clamped to `MAX_ROOTS` so an oversized config cannot outgrow the cap. The
  refill loop no longer compares against `roots`, and a dead Root is still bought back as a
  whole new depth-1 tree from the home Bucket (no reattach).
- Ticket 04 also exposed that growth purchases can happen on the first failed probe, before
  the second failure confirms a Root's death. That is intended: restoration and growth are the
  same home purchase, and the dead subtree is unregistered when the death is confirmed. Two
  older slot-seam tests were adjusted to that reality without losing their original claim:
  "a retired root is replaced by a whole new tree from the home bucket" now asserts the dead
  subtree leaves and the live forest is the new whole tree (the strict register-after-unregister
  ordering no longer holds, because the new tree may be bought a sweep earlier); the ticket 03
  "K shadowed purchases …" test asserts the report's `emptyPurchases`/`emptyChanges` because a
  live Root Bucket keeps the slot-wide state `filling`. Tests whose subject is not growth were
  given the exact home Allowance their scenario spends, so growth cannot extend them.
- Renamed/replaced: ticket 02's obsolete "with roots: 1 and a rich home bucket, refill restores
  and never grows a second root" is now "with roots: 1 and a productive home bucket, refill
  grows a second Root and its Children"; the retired-child and retired-root restoration tests
  keep their coverage.
- New slot-seam tests in `src/runner.test.ts`: "with roots: 1 and a productive home bucket,
  refill grows a second Root and its Children", "root growth stops after K metered-empty
  purchases and resumes after the cooldown", "root growth stops at the home bucket's
  Allowance", "root growth stops at the Root maximum with Allowance still left" (20 real
  trees, so the cap is proven rather than only the constant), "a spent or exhausted home
  bucket buys no Root", "stop and drain interrupt a Root-buying growth pass".
