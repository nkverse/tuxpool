# 14: Record the decisions

**What to build:** The decisions this feature locked in are written where a future reader looks
for them: an ADR for the Gateway and the elastic pool, and glossary entries for the terms that
changed meaning.

**Blocked by:** 12

**Status:** ready-for-agent

- [ ] An ADR records the Gateway as the only authenticated door, the lease as port-bound and
      never re-homed, the policy-shaped pool, and the numbers, each with the alternative that
      was rejected and why.
- [ ] The glossary defines the elastic pool and the refined lease, and no longer contradicts
      the code about who owns slots.
- [ ] Every term the ADR and glossary use appears in the glossary, or is ordinary language.

Checks: `npm run check:issues`; a read of the ADR against the shipped behaviour.
