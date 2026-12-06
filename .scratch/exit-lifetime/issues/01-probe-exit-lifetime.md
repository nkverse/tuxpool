# 01: Measure whether an exit outlives the session that created it

**What to build:** A live-relay probe, run as `npm run probe:lifetime`, that buys one root and one
child and reports, in one line per scenario, whether each exit carries traffic while its creator
is alive, after the creator stops, and from a second independent connection. It also reports
whether a child survives the death of the root it was dialled through. The run is capped at four
changes, stops on a refusal, and prints the spend. Results are written into `docs/measurements.md`
with a verdict per scenario. No product behaviour changes.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

## Acceptance

- [ ] `npm run probe:lifetime` starts a real session, buys a root, and prints `root-alive: works`
      with the egress IP the probe endpoint reports.
- [ ] After stopping the creating session, the script dials the same relay host and port from an
      independent connection and prints `root-after-stop: works|refused|timeout|not-measured`.
- [ ] While the creator is alive, a second independent tunnel to the same host and port prints
      `root-concurrent: works|refused|busy|timeout`, naming which of `busy` was observed if any.
- [ ] A child bought through a live root prints `child-alive: works`; after the root is stopped,
      the same child dialled directly prints `child-after-parent-stop: ...`.
- [ ] A child used from a second independent connection while the root is alive prints
      `child-concurrent: ...`.
- [ ] Every scenario line includes the observed egress IP or the exact refusal/timeout text, and
      the final line reports `changes spent: N` where `N <= 4`.
- [ ] The script stops on `limit` or `not-available` and reports the spend so far instead of
      retrying.
- [ ] `docs/measurements.md` gains a numbered section with the command, the observed lines and one
      verdict per scenario, including the relay host the result was proved on.
- [ ] The verdict section names which of the three policies the evidence supports: roots leasable,
      exits session-bound, or exits anonymous.
- [ ] `npm test` and `npm run lint` pass, and no automated test calls the live relay.
- [ ] If the relay cannot be reached, the run reports a failure to run; it is never reported as a
      pass.

## Notes

The script follows the shape of `scripts/probe-nesting.mts`. Reuse `startSession`, `dialThrough`
and the one existing HTTP-through-exit probe; do not add a second proxy client. The port may live
on a specific `serverN` host, so capture and print `snapshot().host`, not just the IP.

## Comments

