# 12: Remove the slot inventory for good

**What to build:** The stored slot list stops existing. A pool whose state was written before
this change comes up on the policy without losing its slots, and no code path reads a written
inventory any more.

**Blocked by:** 10, 11

**Status:** ready-for-agent

- [ ] A snapshot written by the previous version loads into the new version with its slots
      intact, and the pool reports whether it migrated rather than silently discarding them.
- [ ] The configuration surface rejects a slot list and names the policy as the replacement.
- [ ] `docs/state-map.md` describes slots as pool-owned, and the "inventory is forever" rule is
      gone rather than contradicted.
- [ ] Every check passes with no reference to a written slot list left in code, tests, or docs.

Checks: `npm run lint`; `npm test`; `npm run check:issues`; `npm run verify:worker`;
`npm run e2e:browser`.
