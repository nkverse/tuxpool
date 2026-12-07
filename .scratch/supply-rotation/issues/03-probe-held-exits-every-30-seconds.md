# 03: Probe held Exits every 30 seconds in the slot workflow

**What to build:** A live Slot notices a dead Exit in about a minute instead of about two. The slot
workflow asks for a 30-second probe cadence, matching the ADR's 30-second probing decision, while the
code keeps its 60-second default for library callers and the test suite. Two consecutive definitive
probe failures are still required, so the change is cadence only, not a weaker death signal. A guard
check fails if the workflow setting is dropped in a later edit.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A check fails when the slot workflow does not carry `EXIT_PROBE_INTERVAL_MS` set to `"30000"`, so the cadence cannot be silently dropped.
- [ ] `npm test`: a runner given an explicit probe interval probes at that interval, proving the workflow value — not the code default — is what changes behaviour.
- [ ] `npm test`: a runner given no probe interval keeps the 60-second default.
- [ ] `npm test`: death detection still needs two consecutive definitive probe failures, so the faster cadence alone never retires an Exit.
- [ ] `npm run lint` and `npm run check:issues` pass.
