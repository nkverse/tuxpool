# 05: Grow Children toward the branch maximum

**What to build:** A productive Root Bucket fills its Children beyond the configured `branch` floor toward the config maximum, until that Root Bucket is saturated or its Allowance is spent. One saturated Root Bucket does not block the others, and Child growth never spends home Allowance. `stop` and `drain` interrupt a Child-buying pass, and the Slot still ends at `holdMinutes`.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] `npm test`: a Root Bucket with Allowance buys a Child beyond `branch: 1` and registers it; home Allowance is unchanged.
- [ ] `npm test`: Child growth stops after `K` metered-empty purchases on that Root Bucket and resumes after the cooldown.
- [ ] `npm test`: Child growth stops at the Root Bucket's Allowance and at the config maximum.
- [ ] `npm test`: one saturated Root Bucket does not block a productive sibling Root Bucket.
- [ ] `npm test`: `stop` and `drain` interrupt a Child-buying pass.
- [ ] `npm run lint` and `npm run check:issues` pass.
