# 02: Refill on death and restore the slot's shape

**What to build:** While a Slot holds, it restores its supply instead of only shrinking. A dead Child is replaced under its Root, and a dead Root is replaced by a newly bought Root tree with its Children. Replacement stops at the configured `roots` and `branch` shape; growth past those floors is a later ticket. `stop` and `drain` interrupt a refill pass, and the Slot still ends at `holdMinutes`.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `npm test`: a probe retires a Child; a replacement Child with a new IP is registered, and the home Bucket's Allowance is unchanged.
- [ ] `npm test`: a Root is retired; a new Root tree is bought from the home Bucket and its Children are registered.
- [ ] `npm test`: with `roots: 1` and a rich home Bucket, no second Root is bought, proving this slice restores only.
- [ ] `npm test`: `stop` issued during a refill pass stops further purchases; `drain` prevents new purchases.
- [ ] `npm test`: a Slot with no spendable Bucket holds its exits and makes no purchase attempt until the next probe or command.
- [ ] `npm test`: `holdMinutes: 0` still buys once and stops, preserving the build-only shape.
- [ ] `npm run lint` and `npm run check:issues` pass.
