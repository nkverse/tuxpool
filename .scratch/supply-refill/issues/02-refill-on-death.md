# 02: Refill on death and restore the slot's shape

**What to build:** While a Slot holds, it restores its supply instead of only shrinking. A dead Child is replaced under its Root, and a dead Root is replaced by a newly bought Root tree with its Children. Replacement stops at the configured `roots` and `branch` shape; growth past those floors is a later ticket. `stop` and `drain` interrupt a refill pass, and the Slot still ends at `holdMinutes`.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] `npm test`: a probe retires a Child; a replacement Child with a new IP is registered, and the home Bucket's Allowance is unchanged.
- [x] `npm test`: a Root is retired; a new Root tree is bought from the home Bucket and its Children are registered.
- [x] `npm test`: with `roots: 1` and a rich home Bucket, no second Root is bought, proving this slice restores only.
- [x] `npm test`: `stop` issued during a refill pass stops further purchases; `drain` prevents new purchases.
- [x] `npm test`: a Slot with no spendable Bucket holds its exits and makes no purchase attempt until the next probe or command.
- [x] `npm test`: `holdMinutes: 0` still buys once and stops, preserving the build-only shape.
- [x] `npm run lint` and `npm run check:issues` pass.

## Comments

- Branch: `ticket/supply-refill-02`
- Commit: `5050d166` (code and tests)
- `npm test` — 498/498 pass
- `npm run lint` — pass (typecheck, worker typecheck, web typecheck, test tsconfig, knip)
- `npm run check:issues` — pass
- New `SlotOptions` knob: `tickMs?: number`, default `5000` ms. `probeIntervalMs: 0` still probes every tick; together they let slot-seam tests kill an exit in two sweeps without adding a second seam.
- New slot-seam tests in `src/runner.test.ts`: "a retired child is replaced under its root without touching the home bucket", "a retired root is replaced by a whole new tree from the home bucket", "with roots: 1 and a rich home bucket, refill restores and never grows a second root", "stop issued during a refill pass stops further root purchases", "drain issued during a refill pass prevents new root purchases but keeps holding", "a slot with no spendable home bucket holds its exits and buys nothing", "a refill pass with nothing to restore does not spin", "a shadowed refill purchase is dropped, never registered as a duplicate", "holdMinutes: 0 still buys once and stops".
- Deferred: saturation/exhaustion stop rule (ticket 03), and growth past the `roots`/`branch` floors (tickets 04/05). A shadowed refill purchase is dropped and unregistered; stopping further buys against an exhausted bucket needs ticket 03.
