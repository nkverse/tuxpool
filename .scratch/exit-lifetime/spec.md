# Exit lifetime and root reuse

Status: ready-for-human

Related: ADR-0001 §2–§4, `docs/measurements.md` §2, §4, §8 and §12, `README.md`
"Non-negotiables", `GLOSSARY.md` (Bucket, Exit, Change, Allowance).

Measured on 2026-12-06 (`docs/measurements.md` §12). The verdict is a combined reading: a root is
leasable **while the runner holds the session**, every exit is **session-bound for lifetime**, and
the port is **anonymous while alive**. Both tickets are code complete; the remaining gate is the
deploy and the live `npm run prod:check` against schema 4.

## Problem Statement

Every capacity rule in the pool rests on one assumption that has never been measured: **an exit
is only usable while the session that created it is alive.**

That assumption decides three things today:

- A **root** is a tunnel and is never leased, so every root costs one home change and returns no
  leasable exit of its own.
- A parent that fails **drops its whole subtree**, so `branch` healthy exits are lost with it.
- Liveness is represented by a probe the runner performs through the parent chain, not by the
  exit's own ability to carry traffic.

The operator has two concrete doubts about this:

1. Tuxler may hand back an `ip:port` that anyone can use while it is not busy, regardless of who
   asked for it or whether that session is still open. If so, the pool is discarding exits it
   could still lease, and a dead root does not have to kill its children.
2. The relay's port may be tied to a specific relay server, not to the residential IP. The
   pool's `ExitRecord` carries `ip` and `port` but not the host, so a consumer cannot dial from
   the record alone. That gap has to be understood before any lease layer is built.

Until this is settled, the pool makes an expensive choice (one change per root, never leased)
on a guess, and the cockpit cannot tell the operator whether "wasted" roots are a real cost or
just an unverified rule.

## Solution

One live-relay experiment that answers the question directly, then one policy change chosen by
the evidence.

The experiment buys a small number of real exits and asks, for each one, four questions:

- Does the exit carry traffic **while its creating session is alive**?
- Does it still carry traffic **after that session is stopped**?
- Can a **second, independent connection** use it, and does the relay report `busy` or refuse?
- Does a **child** survive the death of the **root** it was dialled through?

The answer is recorded as a verdict per scenario in `docs/measurements.md`. Then the pool adopts
exactly one of three policies:

- **Independent exits:** roots become leasable and a dead parent retires only its tunnel, not its
  usable children. Inventory grows and the "never lease a parent" rule is narrowed to "never
  lease a parent that cannot safely serve both roles".
- **Session-bound exits:** the current rules stay, and the spec records why. The root is the
  documented price of a fresh bucket.
- **Anonymous exits:** if any address can use an exit, leases must be authenticated at the
  pool's edge; port secrecy is never a security boundary.

## User Stories

1. As an operator, I want to know whether an exit keeps working after its creating session
   stops, so that the pool does not throw away capacity on an unverified assumption.
2. As an operator, I want to know whether a root can be leased while it also carries its
   children, so that one home change can yield its own exit plus its children's exits.
3. As an operator, I want a dead root to cost only its tunnel when its children still work, so
   that one flaky residential IP cannot erase `branch` healthy exits.
4. As an operator, I want the measured verdict to name the relay host as well as the IP and
   port, so that a future lease layer knows what to dial.
5. As an operator, I want the experiment to spend a bounded, reported number of changes, so that
   answering the question cannot exhaust the account.
6. As an operator, I want each scenario printed as a one-word verdict with the observed egress
   IP, so that I can tell `refused` apart from `timeout` apart from `not measured`.
7. As an operator, I want the results written into `docs/measurements.md`, so that the next
   reader sees evidence rather than a claim in a comment.
8. As an operator, I want the experiment to distinguish "the exit is gone" from "the probe
   endpoint is unhappy", so that an outage does not read as a dead exit.
9. As an operator, I want a second connection attempt to report whether the exit was busy, so
   that concurrent use is a measured property rather than a guess.
10. As an operator, I want the pool to stop dropping children when their parent tunnel dies, if
    the evidence says they survive, so that the forest recovers capacity instead of shrinking.
11. As an operator, I want the cockpit to show a root as leasable when the evidence supports it,
    so that the operator sees the full inventory.
12. As an operator, I want a lease to be authenticated by the pool rather than by knowing a port,
    so that a discovered port is not a usable credential.
13. As an operator, I want the bucket accounting to stay unchanged by this work, so that the
    per-address change budget still explains every spend.
14. As an operator, I want a runner to survive a root death without unregistering exits that
    still pass a probe, so that unregister follows evidence, not ancestry.
15. As an operator, I want the decision recorded as one of three named policies, so that a later
    change cannot quietly reverse the measurement.
16. As a maintainer, I want the experiment's classification logic unit-tested, so that a live run
    is the only part that depends on the relay.
17. As a maintainer, I want the probe to reuse the existing session, tunnel and probe code, so
    that there is one implementation of "fetch through an exit".
18. As a maintainer, I want the current behaviour preserved when the result is inconclusive, so
    that an unanswered question does not destabilise a working pool.

## Implementation Decisions

### The seam

One new live-relay script in the existing `probe:*` family, run as `npm run probe:lifetime`. It
follows `probe:nesting`: it logs in with `TUXLER_*` credentials, prints labelled lines, and exits
non-zero when it cannot reach the relay. It reuses `startSession`, `dialThrough` and the existing
HTTP-through-exit probe rather than adding a second proxy client. The HTTP probe currently lives
inside the tree module; expose it as the one shared "GET through this dialer" function.

No product code changes in this feature's first ticket. The script is an instrument.

### Scenarios

Each scenario prints `name: verdict` plus the evidence it observed.

1. **Root alive.** Start a session, spend one change, hold the root `serverN:port`, and fetch the
   probe endpoint through it. Expect the endpoint's IP to equal the root's residential IP.
2. **Root after its session stops.** Stop the creating session, wait for the relay's close, then
   dial the same `serverN:port` from the script directly and fetch again. Record `works`,
   `refused`, `timeout` or `not-measured`.
3. **Root concurrently.** While the creator is still alive, open a second independent tunnel to
   the same `serverN:port` and fetch. Record whether both succeed, whether the second is refused,
   and whether the word `busy` appears in any reply.
4. **Child alive, then root dead.** Buy a child through the live root. Prove the child, stop the
   root, then prove the child through its own `serverN:port`. Record whether the child survives.
5. **Child concurrently.** While the root is alive, use the child from a second independent dial
   in parallel with the first. Record the result.

A sixth check is best effort: reconnect a session through the same root address after the first
has stopped and read `changesUsed`. If it cannot be done without spending an extra change, mark
it `not-measured` with the reason rather than guessing.

### Bounds and safety

- The run spends at most four changes: one root, one child, and at most two retries.
- The script stops on the first `limit` or `not-available` reply and reports the spend so far.
- It never prints credentials, and never calls the real probe endpoint in an automated test.
- A timeout after the tunnel opened is reported as a timeout, not as proof the exit is dead.

### The verdict and the policy

`docs/measurements.md` gains a numbered section with the exact command, the observed lines and a
short verdict per scenario. The verdict names one of the three policies. The follow-up ticket
implements only that policy.

Policy consequences, stated now so the implementer does not invent them later:

- **Roots leasable.** A root may appear in `TreeReport.exits` as a leasable exit and be
  registered. The exit record needs the relay host in addition to `ip` and `port`, a role marker
  so the cockpit can distinguish a tunnel that is also a lease from a leaf, and — for a child —
  the parent chain (`via`), because a child is never reachable on its own port.
- **Children survive.** A parent failure retires the tunnel, keeps the children that still pass
  a probe, and stops treating ancestry as liveness. Liveness requires a passing probe **and** a
  complete dial path; a record that cannot be dialled is never live, and ancestry alone never
  keeps an exit live.
- **Exits anonymous.** The lease layer must authenticate; a record's `ip:port` is treated as
  public. This is a constraint on the future edge relay, not a change to the registry today.
- **Exits session-bound.** No code change. The rationale is recorded and the question closes.

## Testing Decisions

A good test drives the pool through its public surface and asserts what an operator can observe:
an exit appears or does not appear, is leasable or not, stays registered or is unregistered. It
does not assert private maps or call order.

- **Unit, no relay:** the classification of observations into a verdict is a pure function with
  table tests. It covers `works`, `refused`, `timeout`, `busy`, `not-measured` and the spend cap.
  Prior art: `src/tree.test.ts` probe cases and `src/probe.test.ts`.
- **Fake relay:** if the verdict makes roots leasable or children survivable, the policy test uses
  the existing fake relay and fake dialer to prove the reported exits and the unregister calls.
  The runner names three injection seams for this: `bucketReader` (never log in to the real
  relay), `probe` (never touch the network), and `resolveEndpoint` (map relay hosts to loopback).
  Prior art: `src/tuxler/fake-relay.ts`, `src/runner.test.ts` per-bucket accounting.
- **Live:** `npm run probe:lifetime` is manual and is the only check that touches the real relay.
  Its result is the evidence recorded in `docs/measurements.md`, not a CI gate.
- **Checks for this feature:** `npm test`, `npm run lint`, `npm run check:issues`. A live run is
  reported as run or as a failure to run, never as a pass.

## Out of Scope

- Building the edge lease relay, consumer authentication, or per-key usage.
- Changing the runner's start parameters (`country`, `roots`, `branch`, `holdMinutes`,
  `maxCycles`).
- Depth above one, premium plans, or the `ext_api` path.
- Deploying the root-lease change, running `npm run prod:check`, or building the edge lease relay.
  Ticket 02 ends at a deployable commit; the schema bump belongs to it, and the deploy is the
  human gate.
- Re-measuring the per-bucket change accounting in `docs/measurements.md` §2.

## Further Notes

- This feature exists because the current rules are an assumption, not a measurement. The
  cheapest resolution is a bounded experiment, not a redesign.
- The relay's port lives on a specific `serverN` host (`docs/measurements.md` §8). Any verdict
  about reuse must say which host it was proved on; a result on one server is not proof for all.
- §4 shows a child "change" returning the parent's own IP. That is evidence the endpoint is not
  strictly per-session-owned, but it is not proof that an exit outlives its creator.
- Spending changes is the only real cost. The experiment is capped, and the cap is part of the
  acceptance criteria.
- If the result is inconclusive, keep the current behaviour and say so. Do not widen the
  non-negotiable "never lease a parent exit" without evidence.
