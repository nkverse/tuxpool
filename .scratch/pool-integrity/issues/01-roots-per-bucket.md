# 01: Roots buy their own buckets

**What to build:** A runner started with `roots: 10, branch: 5` builds up to ten root exits and five children under each root, up to fifty leasable exits, from a ten-change home bucket. The cockpit's allowance is the total changes left across the home bucket and every root bucket.

**Blocked by:** None (can start immediately)

**Status:** resolved

## Acceptance

- [x] A `FakeRelay` test with 10 home changes, 10 roots and 5 children each records 60 change requests, 10 roots, 50 children and 50 total allowance left (5 per root).
- [x] A 3-root, 5-child test records 18 changes, 15 children and 22 total allowance left (home 7 + three exit buckets at 5 each).
- [x] A parent bucket that reaches zero marks only its remaining children `budget-exhausted`; later roots still build while home has allowance.
- [x] `rotate` is gated on the target exit's parent bucket, not the home bucket.
- [x] `npm test` and `npm run lint` pass.
- [x] No wire message or field changes; `allowance` keeps its type and means total remaining.

## Notes

The old accounting is one `ChangeBudget` seeded from the home bucket and decremented in `TreeBuilder.acquire` for every node. The fix keeps depth>1 correct: each node's exit is the bucket for its direct children. The runner still uses depth 1.

## Comments

- Branch: `ticket/roots-budget`
- Commit: `c2eafa30` (code), merged as `5dc842ad`
- `node --import tsx --test src/runner.test.ts src/tree.test.ts` — 10/10 pass
- `npm test` — 432/432 pass
- `npm run lint` — pass (typecheck, worker typecheck, web typecheck, test tsconfig, knip)
- Deviation from the ticket's original arithmetic: the 3-root test leaves home 7 and three exit buckets at 5 each, so total allowance is 22, not 15. The spec's formula (home + every known bucket) is the one that shipped; the ticket text was corrected.
