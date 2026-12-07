# 03: Publish when a slot's cycle ends

**What to build:** A holding runner reports the moment its cycle ends, and the snapshot carries
that deadline per slot. A consumer can then be told when the exit it holds is scheduled to be
replaced, without the Gateway inventing an estimate from a hold it cannot see.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A runner's report includes the cycle end time and the pool object accepts and stores it
      through the same whitelist every other reported field passes.
- [ ] `GET /v1/snapshot` shows the deadline for a holding slot and shows none for a slot that
      is not holding.
- [ ] A report whose deadline is missing, malformed, or in the past is refused or cleared, and
      never replaced by the server's own clock.

Checks: `npm test`; `npm run verify:worker`.
