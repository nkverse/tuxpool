# Slot supply refill and saturation

Status: ready-for-agent

Related: ADR-0001 §3–§4 and §10, ADR-0002, `docs/measurements.md` §4, §5, §10 and §12,
`README.md` "Non-negotiables", `GLOSSARY.md` (Slot, Bucket, Exit, Root, Child, Allowance, Change,
Cycle, Supervisor).

## Problem Statement

A Slot buys its exits once. The runner builds a fixed forest — `roots` Roots, each with `branch`
Children — and then only holds it. During the hold the single supply action is replacing a dead
Child under a Root the runner already holds. A dead Root is dropped with its whole subtree and is
never replaced. A Slot therefore only shrinks for the rest of its Cycle, even when its home Bucket
still has Allowance, and it never asks Tuxler for a fresh address after the build.

The three operator questions and their measured answers:

- **Dead exits are checked, but not refilled.** A probe sweep runs about every 60 seconds during
  hold, and two consecutive definitive failures retire an Exit. A dead Child is replaced
  one-for-one; a dead Root takes its subtree with it and is never bought again.
- **New IPs are never searched for.** After the build the Slot can only spend on Buckets it
  already holds. A new home Bucket requires a new Runner with a new egress IP.
- **Duplicates stop an Exit, not a Bucket.** A duplicate IP is retried twice for one acquisition and
  then that Exit is given up. Nothing records how often a Bucket returns a metered purchase that
  yields no usable Exit, so nothing stops spending on an exhausted address and nothing resumes when
  supply returns. Worse, the ledger charges a Change for every attempt, including a reply the relay
  did not meter.

The duplicate hypothesis is now measured (`docs/measurements.md` §13). A fresh Root does **not**
start returning duplicates as the Bucket depletes: every metered Change returned a distinct IP
(10/10), the duplicate rate was flat across depletion bands (0.50 / 0.40 / 0.50), and each repeat was
the exit the previous buy had just delivered, returned **without moving the Bucket's counter**. A
repeat is an unmoved request, not evidence of depletion. At buy 4 of that run three repeats had
already appeared with nine Changes still unspent, so a rule that counts repeats as strikes would stop
a productive Bucket early. The stop rule must strike on metered Changes that produce no new Exit, and
the fix for the repeats themselves is to pace Changes per paying Bucket rather than per node.

## Solution

Five changes, in dependency order.

1. **Measure the duplicate hypothesis first.** A new live probe buys Roots from one home Bucket,
   one fresh session per buy, and records each returned IP, whether it duplicates an IP already
   seen, the Bucket's depletion, and the relay outcome. It reports duplicate rate overall and per
   depletion band. The result is written into `docs/measurements.md` and decides the saturation
   threshold. The probe is bounded in Changes, stops on limit or silence, and is not a CI gate.
2. **Refill supply on death and on demand.** The hold loop gains a refill pass. After a probe
   sweep — and whenever a purchase or retirement leaves the Slot below a productive shape — the
   Slot replaces dead Children under productive Roots, buys a new Root tree when a Root died or the
   home Bucket is productive, and grows Children under productive Roots toward the branch maximum.
   `roots` and `branch` become the starting shape, not a ceiling: the Slot may grow past them until
   every reachable Bucket is saturated or its Allowance is spent, bounded by the config maxima.
3. **Stop at saturation, resume after a cooldown.** Each Bucket tracks consecutive **metered empty**
   purchases: a Change the relay charged that produced no unique live Exit. After `K` consecutive
   (default 3, configurable) the Bucket is saturated: no further Change is spent there until a
   cooldown (default 5 minutes, configurable) expires. A unique live Exit resets the streak. A
   repeat-by-IP that the Bucket counter did not move is an **unmoved request**: it is not charged to
   the ledger, not counted as a strike, and is retried after the Bucket's quiet window. A relay
   `limit`, `not-available` or `not-entitled` reply marks the Bucket exhausted instead, with no retry
   until the relay's reset. When every Bucket is saturated or exhausted the Slot stays in `holding`,
   reports the supply state, and tries again when the earliest cooldown or reset arrives.
4. **Pace Changes per paying Bucket.** The quiet window after a change is a property of the Bucket,
   not of one node's session, so two siblings on the same Bucket must not change within it. Pacing
   moves from node id to the paying Bucket key; this is the root cause the probe exposed, and it
   keeps a healthy Bucket from looking like a duplicate-prone one.
5. **Keep duplicate safety where it lives.** The in-runner IP ledger and the shared registry remain
   the authorities. A metered purchase that duplicates a live held IP is dropped and counted as
   empty; a registry `shadowed` result is unregistered immediately and also counted. No Slot hands
   out a duplicate. A duplicate that replaces a dead holder is still accepted, because the newer copy
   is the working one.

## User Stories

1. As an operator, I want a Slot to buy a new Root when a Root dies, so that one flaky residential
   IP does not permanently shrink the pool.
2. As an operator, I want a Slot to replace a dead Child under its Root while that Root's Bucket has
   Allowance, so that depth-1 capacity is restored without spending home Allowance.
3. As an operator, I want the refiller to restore dead Children before growing, so that a temporary
   death does not leave a hole while the Slot buys elsewhere.
4. As an operator, I want a new Root to be bought as a whole tree, so that the new Root and its
   Children are usable together and a dead Root's orphaned subtree is not reattached.
5. As an operator, I want existing Root Buckets to be spent on Children before or alongside home
   spending, so that per-Root Allowance that would otherwise go unused is used.
6. As an operator, I want the home Bucket to buy new Roots while it is productive, so that capacity
   grows through new egress IPs rather than only through deeper trees.
7. As an operator, I want `roots` and `branch` to be the starting shape, not a hard ceiling, so that
   a rich Bucket fills as much as Tuxler will give.
8. As an operator, I want growth bounded by the config maxima (`roots` 20, `branch` 10), so that
   "as much as possible" cannot become unbounded.
9. As an operator, I want a Bucket marked saturated after K consecutive **metered** purchases that
   produced no new Exit, so that the refiller stops burning Changes on an exhausted address.
10. As an operator, I want a successful new Exit to reset the streak, so that intermittent supply is
    not mistaken for exhaustion.
11. As an operator, I want a saturated Slot to keep holding its healthy exits and retry supply after
    a cooldown, so that a Bucket that gains supply later is used without a new Cycle.
12. As an operator, I want a spent Bucket (limit, not-available, not-entitled) treated as exhausted,
    distinct from saturated, so that a throttle is never mistaken for empty supply.
13. As an operator, I want the Slot report to say whether supply is filling, saturated or exhausted,
    so that I can tell "working" from "nothing left".
14. As an operator, I want the count of Changes spent on duplicates, so that I can see the cost of
    deduplication.
15. As an operator, I want a registry-shadowed purchase unregistered immediately, so that a
    cross-Slot duplicate does not linger as a dead address.
16. As an operator, I want a duplicate that replaces a dead holder to be accepted, so that a newer
    working copy is not thrown away.
17. As an operator, I want the refill pass to run after the probe sweep, so that a retired Exit is
    refilled in the same tick rather than at an unrelated time.
18. As an operator, I want commands checked between purchases, so that `stop` is not delayed by a
    long buying streak.
19. As an operator, I want the refiller to stop buying at `drain`, so that a draining Slot does not
    buy capacity it is about to lose.
20. As an operator, I want the refill state published with the existing report, also after a refill
    purchase, so that the cockpit shows saturation without a new protocol.
21. As an operator, I want the Slot to end at `holdMinutes` as it does today, so that refill does not
    create an immortal Runner.
22. As an operator, I want a Slot with a spent home Bucket to keep holding its productive depth-1
    capacity and end at `holdMinutes`, so healthy exits are not thrown away early.
23. As an operator, I want one saturated Root Bucket to not block healthy Root Buckets, so that
    partial supply is still used.
24. As an operator, I want the home Bucket's saturation to be independent of Root Buckets, so that
    new Roots are still tried while Children are exhausted.
25. As an operator, I want an idle Slot to do nothing rather than loop, so that a fully spent pool
    stays quiet.
26. As an operator, I want the duplicate probe to report same-IP/new-port separately from
    same-IP/same-port, so that I know whether dedupe is about IP identity or port reuse.
27. As an operator, I want the duplicate probe to optionally prove a repeated IP is reachable, so
    that a duplicate is not mistaken for a dead exit.
28. As an operator, I want the duplicate probe to spend a bounded and reported number of Changes, so
    that answering the question cannot exhaust the account.
29. As an operator, I want the probe verdict recorded in `docs/measurements.md`, so that the next
    reader sees evidence rather than a comment.
30. As a maintainer, I want the refill policy tested through the existing slot seam with the fake
    relay and injected probe, so that there is one seam and no private-map assertions.
31. As a maintainer, I want the saturation reducer unit-tested without a relay, so that only the
    live probe touches Tuxler.
32. As a maintainer, I want K and the cooldown configurable through the Runner entrypoint, so that a
    measured duplicate rate can tune them without a protocol change.
33. As a maintainer, I want the refill pass to reuse the existing change ledger, IP ledger and
    registry, so that Allowance and duplicate accounting keep one implementation.
34. As a maintainer, I want the old buy-once shape preserved for `holdMinutes: 0` builds and tests,
    so that build and probe paths keep their behaviour.
35. As a maintainer, I want the existing recycle reasons unchanged, so that the workflow and
    Supervisor do not need a new contract.
36. As an operator, I want an unmetered repeat-by-IP retried after the Bucket's quiet window rather
    than counted as a strike or charged to the ledger, so that a healthy Bucket is never stopped by
    the relay's own pacing.
37. As a maintainer, I want Changes paced per paying Bucket, so that siblings sharing a Bucket cannot
    collide and manufacture duplicates that look like exhaustion.

## Implementation Decisions

### The refill pass

- The hold loop keeps its 5-second command tick, probe sweep, registry heartbeat and publish
  cadence. After a probe sweep it runs one refill pass. A pass is also allowed when a retirement,
  a registry shadow, or a purchase leaves the Slot below its productive shape, so a death detected
  outside the probe cadence does not wait a full interval.
- A pass is ordered and bounded:
  1. apply queued commands and stop on `stop` or `drain`;
  2. restore dead Children under productive Roots;
  3. alternate one Child purchase under a productive Root Bucket with one new Root tree bought
     from the home Bucket, so per-Root Allowance is spent alongside home Allowance rather than
     after it;
  4. stop at a pass budget (default 5 purchases), when no Bucket can spend, or when a command
     arrives; apply commands between purchases.
- The alternation is the answer to "roots or children depending on the context": a productive home
  Bucket opens new Root Buckets, and a productive Root Bucket fills its Children, in the same pass.
- A Root purchase always creates a new depth-1 tree. A dead Root's subtree cannot be reattached,
  so the Root and its Children are bought together. A dead Child is replaced under the same Root
  using the existing replacement path.
- A Root that the registry shadows is dropped with its subtree by the settle pass; when that settle
  removes an Exit, a refill pass runs before the next heartbeat, so a build whose only Root was
  shadowed is replaced instead of ending build-failed.
- `roots` and `branch` are floors and initial shape. Growth is bounded only by saturation, the
  paying Bucket's Allowance, and the existing config maxima. The refill pass never exceeds a
  Bucket's Allowance; the change ledger stays the only authority.
- A pass with nothing to do returns immediately. The Slot does not spin: the next attempt is the
  next probe interval, the next cooldown, or the next command.

### Saturation and exhaustion

- Each Bucket keeps two counters: consecutive **metered empty** purchases and the time until which it
  is saturated. A purchase is **empty** only when a Change was metered and it produced no usable
  Exit: the returned IP duplicates one held by a live owner, the registry returns `shadowed`, the
  acquired Exit is immediately probed dead, or the relay answers `incomplete` after metering. A
  purchase is **productive** when it yields a unique IP accepted by the ledger and registry and not
  immediately dead.
- A **repeat-by-IP that did not move the paying Bucket** is an unmoved request, not an empty
  purchase. A `no-change` reply ("already using") is the same case. Neither is charged to the Change
  ledger, advances the streak, or is retried before the Bucket's quiet window (the same `pacingMs`,
  now keyed by the paying Bucket). The measurement in `docs/measurements.md` §13 is the evidence:
  every metered Change was distinct and every repeat was the exit the previous buy had just
  delivered.
- Metering is inferred from the repeat itself because the `CHANGE` reply carries no counter: a
  `changed` reply whose IP equals the paying Bucket's last issued IP is unmetered; a `changed` reply
  with a new IP is metered. The runner's ledger is charged only for metered purchases, so its
  `remaining` matches the Bucket counter instead of drifting down on free repeats.
- Silence is not a repeat and cannot be proved unmetered, so a silent attempt is charged as a Change
  (the probe family's own measurement is that each attempt costs one). It is not an empty purchase:
  silence says nothing about the Bucket's supply.
- `K` consecutive metered empty purchases (default 3) mark the Bucket saturated until `now +
  cooldown` (default 5 minutes). Both are Runner options with environment-variable overrides; the
  defaults live in one place. Tests set a millisecond cooldown so they do not sleep.
- A productive purchase resets the counter and clears the cooldown.
- A relay `limit`, `not-available` or `not-entitled` reply marks the Bucket **exhausted**. Exhausted
  is not saturated: it is not retried until the relay's reset, and it is reported separately. A
  `limit` answered while the ledger still shows allowance is first retried as a throttle; if the
  relay keeps answering `limit` after the retry budget, the relay is the authority and the Bucket is
  exhausted. A Bucket whose ledger reaches zero is exhausted too: spent is spent.
- Exhaustion clears when the home Bucket's `resetAt` is observed in the past. A Root Bucket has no
  reset reading of its own, so its exhaustion lasts for the Slot's life; the next Runner gets a new
  egress address.
- A registry `shadowed` purchase is unregistered immediately, as it is today, and counts as a
  metered empty for the Bucket that bought it.
- When every reachable Bucket is saturated or exhausted, the Slot is **saturated** (or
  **exhausted** if every Bucket is exhausted). It keeps `holding`, does not spend, and retries when
  the earliest saturation cooldown expires or the relay reset is observed.
- A saturated Bucket never overrides a zero Allowance, and a zero Allowance never counts as a
  saturation strike.

### Pacing per paying Bucket

- The relay ignores a second change inside a short window, and returns the current exit unchanged
  and unmetered. That window belongs to the Bucket, so the pacing clock is keyed by the paying Bucket
  key (`home` for Roots, the Root's instance-qualified id for its Children), not by node id.
- The consequence is that Children under one Root are bought one quiet window apart. That is slower
  than the old per-node pacing and is the price of not manufacturing duplicates; a Root's Children
  are still independent of another Root's Children.
- Pacing stays `pacingMs` (default 5 s) and is not a new option.

### Duplicate identity

- Duplicate identity stays IP-based: the in-runner ledger claims by IP, and the shared registry
  reconciles by IP. A new port on an already-held address is still a duplicate.
- An unmetered repeat-by-IP is recognised by the paying Bucket's last issued IP and retried, not
  treated as a duplicate strike; a metered duplicate held by a live owner is a strike.
- Cross-Slot duplicates stay post-hoc, because Tuxler chooses the IP. The fix is to count the
  shadowed purchase and stop spending on that Bucket, not to predict the address before buying.
- A duplicate that displaces a dead holder is accepted, not counted as empty.

### Runner report

- The Runner report gains optional fields: supply state (`filling`, `saturated`, `exhausted`),
  consecutive empty purchases, Changes spent on empty purchases, and the time of the last
  productive purchase. `phase` stays `holding`; no new runtime state is introduced.
- The fields are optional and defaulted, so an old stored report still loads. No state-machine
  change and no schema version bump are required.
- The cockpit may render these later; this spec only requires them on the wire.

### The live duplicate probe

- A new probe in the existing `probe:*` family, invoked as `npm run probe:dupes`. It reads the
  same credentials as the other probes, reads the home Bucket, prints one JSON line per buy and a
  summary, and exits `0` when the measurement ran and `2` when it could not start.
- Each buy opens a fresh session, so every buy is a **fresh Root** from the same home Bucket. A
  fresh session does not refresh the Bucket, because a Bucket is `(account, egress IP)`. The probe
  states this in its output.
- Each record carries the buy index, relay outcome kind, IP, port, duplicate-by-IP across all buys,
  same-IP/same-port, Changes used and limit, and the depletion band (first, middle, last third).
  A duplicate is decided by IP, matching the ledger and registry.
- The summary reports duplicate rate overall and per depletion band, plus a distinct / repeat /
  refusal table. Same-IP/new-port and same-IP/same-port are separate columns.
- The probe is capped by `--buys` and by the Bucket's remaining Allowance. An unmetered Bucket
  reports no remaining figure, so the cap is then the only bound. It stops on `limit`,
  `not-available`, silence or the cap, and reports the Changes spent. It never exceeds the cap.
- An optional liveness arm proves a repeated IP through the existing probe path; it spends no
  Change and is skipped when the probe endpoint is unusable.
- The aggregation is a pure reducer with table tests against scripted outcomes; the script is a
  thin I/O shell over the existing session and probe code.
- The verdict is recorded as a new numbered section in `docs/measurements.md` with the command, the
  verbatim output, the Change cost, and a verdict on the hypothesis. If the result contradicts the
  default K or cooldown, the spec's follow-up ticket changes the defaults and says so.

### ADR reconciliation

- ADR-0001 §4 already says "hold until dead; refill on death"; this spec closes the gap and extends
  it to refill on saturation. ADR §6 says the probe default is 30 seconds while the code uses 60;
  this spec does not change the cadence and leaves it to the existing probe option. The divergence
  is recorded in Further Notes rather than silently resolved.

## Testing Decisions

A good test drives the slot through the same path a Runner does and asserts what the operator can
observe: an Exit appears or does not, a new Root is bought, a Bucket stops spending, a report says
saturated, a shadowed Exit is unregistered. It does not assert private maps, timers or call order.

- **One seam.** All refill and saturation tests use the existing slot seam: the runner entrypoint
  with its injected probe, bucket reader, registry, endpoint resolver and the fake relay. The fake
  relay scripts `changed`, duplicate IPs, `no-change`, `limit` and silence, and a fresh port per
  `changed` reply, so it already models the duplicate case. No new production seam is added.
- **Unit, no relay.** The duplicate-rate reducer for the live probe is a pure function with table
  tests: distinct, repeat by IP, same-IP/same-port, refusal, and per-band rates. Prior art is the
  existing pure-model tests (for example the lifetime verdict classification).
- **Fake relay, slot behaviour.** Cases: a retired Child is replaced under its Root; a retired Root
  gets a new Root tree; a productive home Bucket buys beyond the configured `roots` floor; a spent
  home Bucket with productive Root Buckets fills Children instead; K **metered-empty** purchases stop
  spending and a cooldown resumes; a productive purchase resets the streak; an unmetered
  repeat-by-IP neither charges the ledger nor advances the streak and is retried; two siblings on one
  Bucket do not change inside the quiet window; `limit` marks exhausted without retry; a shadowed
  purchase is unregistered and counted; `stop` interrupts a pass; a slot with no spendable Bucket
  holds and does not spin; `holdMinutes: 0` keeps the old buy-once shape.
- **Prior art for the loop.** The existing refill pool tests already exercise pacing, a
  no-progress stop, a reset re-arm and a Root-never-leased rule. They are the model for the new
  loop tests, but the new tests target the slot seam, not that legacy pool.
- **Live.** `npm run probe:dupes` is manual and is the only check that touches the real relay. Its
  result is evidence in `docs/measurements.md`, not a CI gate. A live run that cannot happen is
  reported as not run, never as a pass.
- **Checks for this feature:** `npm test`, `npm run lint`, `npm run check:issues`. A ticket that
  changes the web workspace would also run the browser and Astryx checks; this feature does not.

## Out of Scope

- A new Slot runtime state, state-machine changes, or cockpit screens. Only optional report fields.
- Premium plans, `ext_api`, depth above one, and city selection.
- Changing the probe endpoint or its cadence.
- Predicting a cross-Slot duplicate before the purchase.
- Supervisor changes; the existing recycle reasons and `holdMinutes` cycle stay.
- Deploying, running `prod:check`, or bumping the snapshot schema.
- Reviving the legacy standalone refill pool; its ideas are reference only.

## Further Notes

- The duplicate hypothesis was measured (§13) and is not supported. A fresh Root keeps returning
  distinct IPs while the Bucket has Allowance; repeats are unmetered answers for an unchanged Bucket,
  not exhaustion. `K = 3` therefore counts metered empty purchases, which is the rare case the streak
  exists for. If a later measurement shows metered duplicates arriving before the Bucket is spent, K
  and the cooldown are tuned together, and the new values are recorded in `docs/measurements.md`.
- The measured run also exposed a cost bug: the ledger charged every attempt, including replies the
  relay did not meter. That is fixed here by charging only metered purchases. Without it, the runner
  would report a Bucket spent while it still had Allowance.
- Pacing per paying Bucket makes a tree of `branch` Children take up to `branch` quiet windows to
  build. The measured relay behaviour makes that unavoidable if duplicates are to be avoided; a
  later measurement of the true quiet window could shrink `pacingMs`, but not in this feature.
- "Fresh Root" means a new session, not a new Bucket. A Bucket is `(account, egress IP)`, so every
  Root a Runner buys is metered on the same home Bucket.
- Spending Changes is the only real cost. The probe is capped, the refill pass is bounded, and a
  saturated Slot spends nothing while it holds.
- ADR-0001 §6 says a 30-second probe interval; the code uses 60. The difference predates this spec
  and is left visible here so a later reader does not assume the ADR and the Runner agree.
- The prior capacity spec deliberately put "automatic replacement beyond the Root's Bucket
  Allowance" out of scope. This feature is the follow-up that crosses that boundary, with
  saturation as the stop rule.
