# 01: Roots buy their own buckets

**What to build:** A runner started with `roots: 10, branch: 5` builds up to ten root exits and five children under each root, up to fifty leasable exits, from a ten-change home bucket. The cockpit's allowance is the total changes left across the home bucket and every root bucket.

**Blocked by:** None (can start immediately)

**Status:** claimed

## Acceptance

- [ ] A `FakeRelay` test with 10 home changes, 10 roots and 5 children each records 60 change requests, 10 roots, 50 children and 50 total allowance left (5 per root).
- [ ] A 3-root, 5-child test records 18 changes, 15 children and 15 total allowance left.
- [ ] A parent bucket that reaches zero marks only its remaining children `budget-exhausted`; later roots still build while home has allowance.
- [ ] `rotate` is gated on the target exit's parent bucket, not the home bucket.
- [ ] `npm test` and `npm run lint` pass.
- [ ] No wire message or field changes; `allowance` keeps its type and means total remaining.

## Notes

The old accounting is one `ChangeBudget` seeded from the home bucket and decremented in `TreeBuilder.acquire` for every node. The fix keeps depth>1 correct: each node's exit is the bucket for its direct children. The runner still uses depth 1.

## Comments
