# End a Cycle early when the Slot cannot grow

Status: ready-for-agent

Related: `.scratch/supply-refill/spec.md`, ADR-0001 §3–§6 and §10, `GLOSSARY.md`
(Slot, Bucket, Cycle, Allowance, Change, Root, Child, Leasable/Lease), and
`docs/measurements.md` §13–§14.

## Problem Statement

A Slot holds until `holdMinutes`, even when it can no longer grow. Today the hold loop has exactly two
exits: the hold expires, or the operator stops it. Nothing inside the loop ends a Cycle because the
Slot is dry.

That is expensive in the two cases the operator actually hits:

- **One live Exit and a spent Bucket.** The runner's own Bucket — the one named by its egress IP, and
  the only source of new Roots — has no Allowance left. The Slot cannot build another Root, and with a
  token pool of one or two Exits it cannot grow Children fast enough to matter. It nevertheless holds
  for the rest of the hour. A fresh egress IP would be a fresh Bucket and up to `roots` new Roots
  within minutes.
- **No live Exits and no spendable Bucket.** The Slot serves an empty pool for the remainder of the
  hour. The operator's goal is the largest possible live pool; an empty Slot is strictly a cost.

The operator's requirement is not "hold less" but "recover faster": when Tuxler can still offer
supply to a fresh egress IP, the system should take it immediately rather than wait out a clock.

The hard constraint is that a Bucket is `(account, egress IP)`. A new Bucket therefore requires a
new egress IP, which requires a new Cycle — a new runner. A running Slot cannot acquire a Bucket, so
"get a new Bucket now" means "end this Cycle now so the workflow dispatches the next one".

At the same time, a Slot with a genuinely large productive pool must not be thrown away: a spent
runner's Bucket does not stop existing Roots from spending their own Allowance on Children, and
those Exits are still leasable. Early rotation must be a threshold decision, not "any spend".

## Solution

The Slot ends its Cycle as soon as its supply is dry **and** its pool is below the shape it was
asked to build. The decision is evaluated on every hold tick, so the Cycle ends within seconds and
the workflow dispatches a fresh runner with a fresh egress IP and a fresh Bucket.

The rule, in the operator's terms:

> If the runner's own Bucket cannot pay for another Root, and the Slot holds fewer leasable Exits
> than the configured starting shape, end the Cycle now and recycle. Otherwise keep holding and
> growing.

Concretely:

- **Dry** means the runner's own Bucket is spent (its Allowance ledger is at zero), or the relay has
  refused it (`limit`, `not-available`, `not-entitled`, `exit-unavailable` with limits), or it has
  re-saturated after already using one cooldown. A first saturation is not dry; it is a cooldown.
- **Below shape** means the Slot's leasable Exit count is under `rotateBelow`, which defaults to the
  configured `roots` — the shape the operator asked for, not the size the forest has since grown to.
- **End now** means the Cycle returns with `recycle: true` and the existing `budget-exhausted`
  reason, so the workflow's recycle step runs unchanged.

The consequences the operator chose:

- The runner's own Bucket spent with 1 leasable Exit and `roots: 10` → rotate within one tick; a new
  egress IP starts building.
- The runner's own Bucket spent with 12 leasable Exits → keep holding and growing Children until
  `holdMinutes`.
- Every reachable Bucket spent with 0 leasable Exits → rotate immediately (covered by the same
  threshold, no special case).
- First saturation → wait one cooldown and retry; a Bucket that recovers is reused.
- Re-saturated after that cooldown with a pool below shape → rotate.
- Root Buckets still having Allowance does not delay rotation: the runner's own Bucket is the only
  source of new Roots, and a fresh Bucket unlocks whole new Root subtrees, which is worth more than a
  few extra Children.
- `drain` still finishes its hold; `stop` never recycles.

Death detection also becomes twice as fast: the slot workflow probes held Exits every 30 seconds,
matching ADR-0001 §6, instead of the code's 60-second default.

## User Stories

1. As an operator, I want a Slot whose Bucket is spent and whose pool is below its starting shape to
   end its Cycle within one tick, so a fresh egress IP starts building instead of holding a token
   pool for an hour.
2. As an operator, I want a Slot with no leasable Exits and no spendable Bucket to end immediately,
   so the pool never serves an empty Slot for the rest of the hold.
3. As an operator, I want a Slot with a large productive pool to keep holding and growing, so
   rotation does not throw away capacity I already paid Changes for.
4. As an operator, I want the rotation threshold to default to the `roots` I configured, so the
   common configuration does the right thing without a second setting.
5. As an operator, I want to raise the threshold to rotate whenever the runner's own Bucket is spent,
   so I can maximise new-Bucket throughput at the cost of abandoning larger pools.
6. As an operator, I want to set the threshold to 1 so rotation happens only when the pool is
   completely empty, so a Slot holding any Exits always finishes its hold.
7. As an operator, I want to set the threshold to 0 to disable early rotation entirely, so I can
   reproduce the previous "always hold" behaviour or debug a Slot that rotates too eagerly.
8. As an operator, I want the first saturation of a Bucket to wait out its cooldown, so a Bucket
   that would have recovered is not replaced by a new runner.
9. As an operator, I want a Bucket that re-saturates after its cooldown to trigger rotation when the
   pool is below shape, so a permanently stuck Bucket does not idle for an hour.
10. As an operator, I want relay exhaustion (`limit`, `not-available`, `not-entitled`,
    `exit-unavailable` with limits, zero ledger) to rotate immediately, so a refusal is not waited
    out.
11. As an operator, I want an announced relay reset that arrives before the hold ends to unblock the
    Slot instead of rotating it, so a Bucket that is about to refill is reused.
12. As an operator, I want an unmetered Bucket never to be treated as spent, so a Slot on an
    unmetered account holds for its full time instead of rotating pointlessly.
13. As an operator, I want `drain` to finish its hold even when the pool is below shape, so draining
    is not silently converted into an early recycle.
14. As an operator, I want `stop` to keep winning over rotation, so a Slot I stopped does not come
    back as a new runner.
15. As an operator, I want the Cycle to end through the normal end-of-Slot path, so the registry is
    released, the report is published and the cockpit sees the Slot's final state.
16. As an operator, I want a log line naming the rotation with the pool size, the threshold and the
    Bucket state, so a live run explains why a Cycle ended.
17. As an operator, I want rotation to reuse the existing `budget-exhausted` reason, so the workflow,
    the Supervisor and the protocol need no change.
18. As an operator, I want Exits probed every 30 seconds in the slot workflow, so a dead Exit is
    detected and replaced sooner.
19. As an operator, I want a spent runner's Bucket to rotate even when Root Buckets still have
    Allowance, so I do not trade a fresh Bucket for a handful of Children.
20. As a maintainer, I want the rotation decision in one module as a pure function, so the policy can be
    read, tested and changed without touching the hold loop's structure.
21. As a maintainer, I want the cooldown-usage counter to live with the supply state that records
    the event, so there is one source of truth and the rotation module only reads it.
22. As a maintainer, I want the decision evaluated after the tick's purchases settle, so the Slot
    never rotates between a reserved Change and its reply.
23. As a maintainer, I want the threshold clamped to a documented range, so a bad environment value
    cannot make a Slot rotate on every tick.
24. As a maintainer, I want Slot-seam tests with the fake relay for the timing and the hold outcomes,
    so the behaviour is proven where every other hold behaviour is proven.
25. As a maintainer, I want the rotation module's decision table unit-tested, so every combination of
    Bucket state and pool size has one obvious expected answer.
26. As a maintainer, I want a live Slot run recorded in the measurements document, so the first real
    rotation is evidence rather than a claim.
27. As a maintainer, I want no new runtime state, recycle reason or protocol field, so this ships
    without a schema version bump.
28. As a maintainer, I want the probe cadence change confined to the slot workflow, so tests and
    library callers keep the 60-second default.

## Implementation Decisions

### Where the policy lives

- A new rotation module owns the policy. It exposes a **pure decision**: given the runner's own
  Bucket state, the number of cooldowns that Bucket has already used, the leasable Exit count, the
  threshold, the time left in the hold, the cooldown's end, and whether the Slot is draining, it
  answers "end the Cycle" or "keep holding". It has no I/O, no clock and no knowledge of the relay.
  Time is passed in, not read, so the cooldown-outlasts-the-hold exception is testable without
  waiting five minutes.
- The module does not own the cooldown counter. The supply tracker already records the moment a
  cooldown starts, so it exposes how many cooldowns a Bucket has used as a read-only figure. The
  rotation module consumes that figure. This keeps one source of truth for supply state, which is
  the same rule the existing `limits` and home-Bucket constants follow.
- The runtime that builds and holds a Slot calls the module once per hold tick, after commands, the
  probe/refill block and the heartbeat block have all settled. Evaluating there means a refill that
  spends the last Change rotates in the same tick, and no purchase is ever abandoned between its
  reservation and its reply.

### What "dry" means, precisely

| Bucket observation | Meaning | Rotation effect |
|---|---|---|
| Allowance ledger at `0` | spent | dry |
| Ledger `null` (unmetered or not yet reported) | not spendable but not spent | not dry |
| Relay `limit` after throttle retries | exhausted | dry |
| Relay `not-available`, `not-entitled`, `exit-unavailable` with limits | exhausted | dry |
| Exhaustion cleared by the relay's announced reset | filling | not dry |
| Inside the first cooldown | saturated | not dry |
| Saturated again after a cooldown was used | re-saturated | dry |
| Filling, or productive | healthy | not dry |

- "Re-saturated" is not a timer. It requires an actual post-cooldown purchase that comes back
  metered-empty, so the Bucket must have been retried and failed again.
- A cooldown that would end after `holdMinutes` rotates immediately instead of waiting: there is no
  hold left for the cooldown to protect. This is the only case where a first saturation rotates, and
  it is recorded as a deliberate exception.
- Exhaustion is per Bucket. Only the runner's own Bucket is consulted, because it is the only source
  of new Roots; Root Buckets decide whether Children can still be bought, not whether a new Cycle is
  worth starting.

### The threshold

- `rotateBelow` defaults to the configured `roots` (the starting shape), not the current forest size.
  A Slot that has grown to 20 Roots still rotates once its leasable count falls under the configured
  floor; if growth raised the bar instead, a large forest could never rotate.
- The comparison is `leasable`, the Exits a consumer can be handed now, not `ready` and not
  `uniqueIps`.
- Accepted range is `0..1000`, clamped like the other runner options. `0` disables early rotation;
  `1` rotates only when the pool is empty; a value above the maximum possible forest size means
  "rotate whenever the runner's own Bucket is dry". A default of `roots` is clamped to the same
  `1..MAX_ROOTS` range as the floor itself.
- The environment override is `TUXPOOL_ROTATE_BELOW`, wired next to the existing saturation
  overrides in the runner's command-line entry point.

### Ending the Cycle

- Rotation ends the Cycle through the existing end-of-Slot path: stop the builders, release the
  registry, publish the final report, return.
- The result is `recycle: true` with `reason: "budget-exhausted"`. No new reason, no protocol or
  schema change; the workflow already re-dispatches on `recycle=yes`.
- `stop` still produces `stop-requested` and `recycle: false`. `drain` still produces `drained` and
  finishes the hold, so the decision module must be given the draining flag rather than inferring it.
- The log line names the reason explicitly, for example "rotate: own Bucket spent, 1 leasable under
  10, recycling for a fresh egress IP", so a live run is diagnosable from its own output.

### Probe cadence

- The slot workflow sets `EXIT_PROBE_INTERVAL_MS` to `30000`, matching ADR-0001 §6.
- The code default stays `60000` so the library and the test suite are unaffected.
- Two consecutive definitive probe failures are still required, so worst-case detection moves from
  about two minutes to about one.

### Interaction with existing behaviour

- Refill, growth to `MAX_ROOTS`/`MAX_BRANCH`, saturation strikes, quiet-window pacing and duplicate
  refusal are unchanged. Rotation only decides when the Cycle ends.
- A build that finishes with zero leasable Exits still ends `build-failed` before the hold begins;
  rotation is a hold-time decision only.
- The Supervisor needs no change: it already dispatches a fresh chain with `cycle = 1` after a chain
  stops, and `maxCycles` bounds a rotating chain in the meantime.

## Testing Decisions

A good test here states what an operator can observe: how long the hold ran, why it ended, whether
the workflow would recycle, and what the relay was asked to spend. It does not assert private maps,
internal flags or the order of unrelated branches.

### Seams

- **The rotation module's pure decision** — the new seam, unit-tested across the full decision table:
  every Bucket state, below/at/above the threshold, draining or not, threshold `0`/`1`/default, and
  the cooldown-outlasts-hold exception. This is the table most likely to regress and it needs no
  fake relay to check.
- **The supply tracker** — a unit test for the cooldown-usage figure: it increments once per cooldown
  actually entered, not per metered-empty purchase; it does not increment while a cooldown is merely
  running; it is visible per Bucket key and not shared between Buckets.
- **The Slot seam (`runSlot`)** — the integration seam already used by every hold, drain, refill and
  saturation test. These tests use the fake relay, an injected probe, a bucket reader and a registry,
  with `tickMs` shrunk to milliseconds. They prove the module is actually consulted on the tick and
  that the Cycle ends, rather than proving the predicate a second time.

### Slot-seam cases

- Runner's own Bucket spent, one live Exit, `roots: 3` → the hold ends in a few ticks with
  `budget-exhausted` and `recycle: true`, and the relay is asked for no further Change.
- Runner's own Bucket spent, leasable count at the threshold → the hold runs to `holdMinutes`. The
  distinguishing assertion is elapsed time, because the final reason is `budget-exhausted` in this
  case too; assert that no recycle happened *early* and that the relay is not asked for another Root
  Change that cannot be paid for.
- Every reachable Bucket spent with zero Exits → the hold ends immediately with `budget-exhausted`.
- `rotateBelow: 0` with one live Exit and a spent Bucket → holds to `holdMinutes`.
- First saturation with a below-threshold pool → holds through the cooldown and resumes buying when
  the cooldown ends; no recycle while the Bucket recovers.
- Re-saturation after a used cooldown with a below-threshold pool → recycles.
- A relay reset that arrives before the hold ends → the Slot keeps holding, no recycle.
- Unmetered account with a below-threshold pool → holds the full time.
- `drain` with a below-threshold pool and a spent Bucket → finishes the hold, reason `drained`, no
  recycle from rotation.
- `stop` during a below-threshold hold → reason `stop-requested`, `recycle: false`.
- A refill that spends the last Change on the runner's own Bucket rotates in the same tick, and the
  Change already spent is reported, not lost.

### Prior art

- The hold, drain, refill and saturation tests in the runner suite are the model: fake relay, `tickMs`
  in the low tens of milliseconds, assertions on `result.reason`, `result.recycle`, `result.leasable`,
  `result.changesSpent` and the relay's change counters.
- The supply tracker's existing unit tests are the model for the cooldown-usage figure.

### Workflow cadence

- A check that the slot workflow carries `EXIT_PROBE_INTERVAL_MS: "30000"`, so the setting cannot be
  dropped in a later edit.
- A runner test that an explicit `probeIntervalMs` is honoured, proving the workflow value is the
  only thing that changes behaviour.

### Live evidence

- One live Slot on a throwaway egress IP, recorded in the measurements document as the next numbered
  section: the runner's own Bucket is driven to zero, the pool is held below the threshold, and the
  log shows the rotation, the new Cycle's egress IP and a fresh Bucket reading. Same shape as the
  recorded supply-refill run.

## Out of Scope

- Acquiring a Bucket inside a running Slot. It is impossible without a new egress IP; this spec only
  ends the Cycle sooner so the next one starts.
- Any new runtime state in the slot state machine, and any cockpit change.
- Changing the saturation strikes, the cooldown length, the quiet-window pacing or duplicate
  handling.
- Rotating on a Root Bucket's state, or on a per-Country supply signal.
- Pool-config schema for the threshold; the runner option and its environment override are enough.
- Supervisor changes, a new recycle reason, or a protocol/schema version bump.
- Predicting GitHub's egress-IP reuse. The existing `egress-ip-reused` exit and `maxCycles` already
  bound a chain that keeps landing on a spent IP; the missing backoff for a run of spent addresses is
  a separate planning item, recorded in Further Notes.

## Further Notes

- **Read against ADR-0001 §4 ("nothing expires an exit on a timer"), this is still supply-driven.**
  Rotation fires because the runner's own Bucket is dry, not because an Exit is old; the hold bound
  stays `holdMinutes`, and deaths are still found by two failed probes. The only time-shaped exception
  is a cooldown that cannot finish inside the hold, which is also a statement about supply.
- **Each rotation is a new runner.** The chain is bounded by `maxCycles` (default 50); the Supervisor
  then starts a fresh chain with `cycle = 1`. A Slot that repeatedly lands on a spent egress IP exits
  `egress-ip-reused` and re-dispatches, which the same cap bounds.
- **Rotation shrinks the pool before it grows it.** The held Exits are released when the Cycle ends,
  so the pool dips for the length of a build. The threshold exists to make that trade only when the
  current pool is small; the alternative — holding one Exit for forty minutes — was judged worse.
- **A reset before the hold ends is always better than rotating.** The relay's announced reset is
  read from the runner's own Bucket, so the Slot keeps its Exits and resumes buying without paying a
  build.
- **The reset honoured is the instant in the opening Bucket reading, not a mid-hold push.** The
  tracker learns `RESET_INFO` from the runner's first `bucket` snapshot (`noteResetAt`) and marks the
  Bucket exhausted against that instant; nothing re-reads or re-applies a reset announced later in
  the hold. A reset that the relay only pushes into the session mid-hold therefore does not reopen
  the Slot until the next Cycle's reading. That is a known limitation rather than a decision to
  build: it should be tested if the relay ever pushes `RESET_INFO` during a hold.
- **The exception for a cooldown longer than the remaining hold** is deliberate: waiting for a
  cooldown that cannot finish inside the hold protects nothing. If it proves noisy in practice, the
  fix is to lower the cooldown, not to remove the exception.
- **Threshold semantics worth remembering:** `0` disables rotation, `1` rotates only on an empty
  pool, `roots` rotates a token pool, and a value above the maximum forest size rotates whenever the
  runner's own Bucket is dry. That is why the range is documented rather than inferred.
- **The first real rotation is the measurement.** Until a live run shows a new egress IP and a fresh
  Bucket reading after a rotation, this is a plan, not a shipped behaviour.
- **The first live rotation found a broken recycle guard — fixed in the same wave.** The spec assumed
  "the workflow already re-dispatches on `recycle=yes`", but `scripts/runner.mts` wrote `recycle=true`
  while `slot.yml` compared `recycle == 'yes'`. The first live rotation (run 47884363907, commit
  `532398b9`) rotated correctly and its Recycle step was skipped, so no Slot had ever recycled. Commit
  `b92b0cf1` writes `yes`/`no` and a test reads both files together; the re-run then re-dispatched
  cycle 2 onto a different fresh egress. Measurements §15 records the evidence and the failure.
- **A 30-second probe cadence is a floor, not a metronome.** A probe sweep is followed by `refill()` in
  the same tick, so a sweep that buys Roots can delay the next sweep by minutes. That is invisible in
  the rotation chain, where rotation fires on the first dry tick; the cadence arm in §15 measures it
  where the dry Bucket holds (32.7 s and 32.4 s between sweeps, with an 86.6 s gap across a refill).
- **A run of spent egress IPs has no backoff — planned follow-up.** The `egress-ip-reused` startup
  exit is the only defence against GitHub handing back an address that has already spent a Change,
  and it re-dispatches immediately for up to `maxCycles` (default 50) Cycles. A bad GitHub IP pool can
  therefore burn ~50 full runner starts back-to-back — each paying checkout, install and login — before
  the Supervisor's 10-minute tick spaces the retries. Rotation makes this more visible, because a
  chain that rotates now spends its Cycles faster. The planned fix is a cap on consecutive
  `egress-ip-reused` exits: stop after N in a row and let the Supervisor space the retries, rather
  than spend the whole chain in one burst. It is a change to the recycle policy, not to the hold
  decision, so it is out of scope here; it needs its own spec when the rotation work has landed.
