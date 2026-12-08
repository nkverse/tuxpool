# 15: Cockpit Lease identity and error count

**What to build:** The cockpit's Lease column shows the Lease id as the identity and never shows the token, and a non-zero `leaseErrors` count appears so an operator can see an over-limit token instead of a silent gap. The existing controls and `data-testid` values are unchanged.

**Blocked by:** 12

**Status:** resolved

- [x] The existing `exit-lease-<address>` cell shows the Lease id (and the consumer when present), and does not contain the password.
- [x] The token value is absent from the rendered page and from the snapshot payload the cockpit reads.
- [x] A non-zero `leaseErrors` appears next to the existing `totals-leased` count, and is absent when the count is zero.
- [x] The browser acceptance scenario selects `exit-lease-<address>` and proves both the id and the hidden token.
- [x] `npm run e2e:browser` passes.

## Notes

Spec: D4, D8, user stories 24, 50. `LeaseView` already omits the password; this ticket proves the UI uses it and adds the error count. No new screen, queue or core change. The count is a diagnostic, not a durable metric, so the label must not imply history.

## Comments

- Branch: `ticket/gp-15`
- Commit: `f66a8f9d`
- The Lease cell reads `<Lease id> · <consumer>`; the inspector's Lease row uses the same identity.
- `npm test`: pass, 818 tests, 0 fail (after merging `feat/gateway-endpoint` at `d3d844b6`).
- `npm run lint`: pass (typecheck, web typecheck, test typecheck, knip).
- `npm run e2e:browser`: pass, local run 22.2s. The new browser steps read `exit-lease-198.51.100.10:31001`, prove the Lease id and consumer appear, prove the signed token is absent from the cell, the page HTML and `/v1/snapshot`, prove `totals-lease-errors` is absent at zero, and prove it reads `1` beside `totals-leased` after an over-limit token is refused.
- `npm run check:issues`: pass, gateway-endpoint 17 tickets.
