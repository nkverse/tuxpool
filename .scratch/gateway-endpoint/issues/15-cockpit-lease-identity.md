# 15: Cockpit Lease identity and error count

**What to build:** The cockpit's Lease column shows the Lease id as the identity and never shows the token, and a non-zero `leaseErrors` count appears so an operator can see an over-limit token instead of a silent gap. The existing controls and `data-testid` values are unchanged.

**Blocked by:** 12

**Status:** ready-for-agent

- [ ] The existing `exit-lease-<address>` cell shows the Lease id (and the consumer when present), and does not contain the password.
- [ ] The token value is absent from the rendered page and from the snapshot payload the cockpit reads.
- [ ] A non-zero `leaseErrors` appears next to the existing `totals-leased` count, and is absent when the count is zero.
- [ ] The browser acceptance scenario selects `exit-lease-<address>` and proves both the id and the hidden token.
- [ ] `npm run e2e:browser` passes.

## Notes

Spec: D4, D8, user stories 24, 50. `LeaseView` already omits the password; this ticket proves the UI uses it and adds the error count. No new screen, queue or core change. The count is a diagnostic, not a durable metric, so the label must not imply history.
