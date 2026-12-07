# 04: Grow Roots past the configured floor

**What to build:** A productive home Bucket buys additional Roots beyond the configured `roots` floor, each as a new Root tree with its Children, until the home Bucket is saturated or its Allowance is spent, bounded by the config maximum. A spent or exhausted home Bucket buys no more Roots. `stop` and `drain` interrupt a Root-buying pass, and the Slot still ends at `holdMinutes`.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] `npm test`: `roots: 1` with a productive home Bucket buys a second Root and registers its Children.
- [ ] `npm test`: Root growth stops after `K` metered-empty purchases on the home Bucket and resumes after the cooldown.
- [ ] `npm test`: Root growth stops at the home Bucket's Allowance and at the config maximum.
- [ ] `npm test`: a spent or exhausted home Bucket buys no Root.
- [ ] `npm test`: `stop` and `drain` interrupt a Root-buying pass.
- [ ] `npm run lint` and `npm run check:issues` pass.
