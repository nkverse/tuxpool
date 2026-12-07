# 05: Grow Children toward the branch maximum

**What to build:** A productive Root Bucket fills its Children beyond the configured `branch` floor toward the config maximum, until that Root Bucket is saturated or its Allowance is spent. One saturated Root Bucket does not block the others, and Child growth never spends home Allowance. `stop` and `drain` interrupt a Child-buying pass, and the Slot still ends at `holdMinutes`.

**Blocked by:** 03

**Status:** resolved

- [x] `npm test`: a Root Bucket with Allowance buys a Child beyond `branch: 1` and registers it; home Allowance is unchanged.
- [x] `npm test`: Child growth stops after `K` metered-empty purchases on that Root Bucket and resumes after the cooldown.
- [x] `npm test`: Child growth stops at the Root Bucket's Allowance and at the config maximum.
- [x] `npm test`: one saturated Root Bucket does not block a productive sibling Root Bucket.
- [x] `npm test`: `stop` and `drain` interrupt a Child-buying pass.
- [x] `npm run lint` and `npm run check:issues` pass.

## Comments

- Branch: `ticket/supply-refill-05`
- `npm test` — 549/549 pass (39 in `src/runner.test.ts`, including the seven new growth cases).
- `npm run lint` — exit 0 (typecheck, worker typecheck, web typecheck, test tsconfig, knip).
- `npm run check:issues` — exit 0.
- `MAX_BRANCH = 10` is exported from `src/tree.ts` and re-exported from `src/runner.ts`.
  `branch` is the starting floor and initial fan-out; it is clamped to `MAX_BRANCH` exactly as
  `roots` is clamped to `MAX_ROOTS`, so an oversized config cannot build past the growth cap.
- TreeBuilder API: `addChild(parentId: string): Promise<TreeNode | null>`. It refuses a missing,
  dead or non-depth-0 node and a Root already at `MAX_BRANCH`, then buys through the existing
  `spawn(parent)` path — so Bucket pacing, the reservation, supply strikes, the IP-ledger claim,
  the Change ledger and the probe all apply — and pushes the new id into the parent's `children`.
  No second acquisition path exists.
- Child-growth stop rule, checked before every purchase: a Root is grown only while
  `builder.addChild` still has a live depth-0 Root, `root.children < MAX_BRANCH (10)`,
  `ChangeLedger.remainingFor(root's own Bucket)` is `null` (unmetered/unknown) or `> 0`, and
  `SupplyTracker.canSpend(root's own Bucket)` is true (`filling`; a saturated cooldown must have
  elapsed, an exhausted Bucket never qualifies). A `null` result from `addChild` ends that Root's
  growth for the pass rather than retrying the same refusal, and the next Root is still tried.
  The pass budget is shared: `growChildren(REFILL_PASS_BUDGET - rootPurchases)`, so a pass buys at
  most five Root/Child purchases together. Commands, settle and publish run between purchases,
  and a pending `stop`/`drain` returns from the pass before Child growth starts.
- Child growth is metered on the Root's own Bucket (`ownSupplyKey`), never home: the build test
  asserts `ChangeLedger.homeRemaining` is unchanged across two `addChild` buys while the Root
  Bucket falls by two, and the slot test asserts only the build's Root is ever a depth-0 purchase.
- New tests in `src/runner.test.ts`: "addChild buys on the Root Bucket and never touches home
  allowance", "a productive Root Bucket buys Children beyond branch: 1 without spending home",
  "Child growth stops after K metered-empty purchases and resumes after the cooldown", "Child
  growth stops at the Root Bucket's Allowance and at MAX_BRANCH" (two bounded cases; the cap case
  has Allowance to spare so only `MAX_BRANCH` can stop it), "one saturated Root Bucket does not
  block a productive sibling Root Bucket", "stop and drain interrupt a Child-buying pass".
- Tests whose subject is not Child growth now size the Root Bucket's Allowance exactly
  (`refillRelay(viaExitChangesUsed)`, or `viaExitChangesUsed` on an inline relay), the way ticket
  04 sized home, so growth cannot extend their scenarios. The ticket 03 test "home saturation
  leaves a productive Root Bucket able to replace its dead Child" now spends one pass budget of
  grown Children before the retirement is confirmed and then the replacement, because the refill
  pass grows before a two-sweep death is confirmed; it still proves a productive Root Bucket can
  spend while home is saturated, and it asserts the dead Child left the pool.
