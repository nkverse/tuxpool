# Slot state machine — one authoritative model, two hosts

Status: ready-for-agent

Related: ADR-0001 §8 and §10, ADR-0002, `GLOSSARY.md`, `docs/state-map.md`

## Problem Statement

The cockpit tells the operator what it last heard, not what it is doing, and the operator
cannot tell the difference.

Pressing "Start now" produces no visible change anywhere. The row keeps saying "waiting for
supervisor", the desired-state cell already reads running, and the only acknowledgement is a
line inside a dialog that closes on success. There is no moment in the interface that says a
start was requested. Something is happening — GitHub was asked to create a runner — but the
screen has no word for it.

Between "we asked GitHub" and "the slot is ready" there are two real, materially different
situations: a runner has been requested and is queued, and a runner is attached and building.
The cockpit collapses both into one label, so an operator cannot tell whether waiting is
normal or whether the request died. A request that produces nothing stays on screen looking
identical to a request that is about to succeed.

Controls go dead without a trustworthy explanation, and sometimes with the wrong one. The
browser decides for itself which actions are allowed, separately from the server that enforces
them, so the two already disagree: the cockpit disables drain while a slot is draining, and the
server accepts a second drain. When a control is disabled the reason may describe a different
version of the rules than the one that will run.

Failures look like successes. A refused start still records the slot as wanted-running, so the
row can move as though the command worked. Commands can sit unresolved indefinitely. And a
stopped slot silently changes meaning half an hour after it stopped, because the thing that
records its state expires while the intent behind it does not.

Finally, none of this is reproducible. Two operators looking at the same pool can see different
stories, and reloading the page can change what a slot appears to be.

## Solution

One model of what a slot can be doing, written once, hosted authoritatively on the server and
read by the cockpit.

The cockpit gains the vocabulary it is missing. A start becomes visible the instant it is
requested: the button says it is starting, then the row says the runner is being asked for,
then that it is building, then that it is holding. Every one of those is a named state the
server reports, so the operator sees a sequence instead of a silence. A request that never
produces a runner becomes a named failure instead of an eternal hope.

The cockpit stops deciding what is allowed. The server publishes, for each slot, which actions
it would accept and why it would refuse the others; the cockpit renders that. A disabled
control can no longer contradict the code that would run, and a command the server would refuse
cannot be offered.

Failures become visible failures. A refused command changes nothing, says why, and leaves the
dialog open. A command that is never acknowledged ages into a failure. A stopped slot stays
stopped.

Everything the operator sees is a projection of one server-held truth, so a reload, a second
operator, or a reconnect produces the same picture.

## User Stories

1. As an operator, I want the Start button to say it is starting and disable itself the moment
   I click, so that I never submit the same command twice.
2. As an operator, I want to see a progress indication on the button rather than only a
   disabled state, so that I know the click registered.
3. As an operator, I want the slot to change the moment the server accepts my start, so that
   the screen reflects what I did rather than waiting for a runner.
4. As an operator, I want to tell "GitHub has been asked and is queuing" apart from "a runner
   is attached and building", so that I know whether to wait or intervene.
5. As an operator, I want a distinct ready state, so that I can tell a slot that is holding
   capacity from one that is still assembling it.
6. As an operator, I want "waiting for supervisor" to mean exactly that, so that the label is
   never used for a request that has actually died.
7. As an operator, I want a slot that was requested but never produced a runner to become a
   named failure within a bounded time, so that a dead start is not hidden behind a hopeful
   label.
8. As an operator, I want to see a lost slot recover back into waiting when I start it again,
   so that recovery is as visible as the failure.
9. As an operator, I want stopping a lost slot to take it to stopped, so that the action is
   honoured wherever the slot currently is.
10. As an operator, I want the start dialog to close only when the server accepted the command,
    so that closing it never means "we gave up without telling you".
11. As an operator, I want the dialog to stay open with the server's reason when a command is
    refused, so that I can correct it and try again.
12. As an operator, I want a refusal to leave the slot exactly as it was, so that a failed
    action never moves the row.
13. As an operator, I want errors rendered in the same tokenised field or banner treatment as
    the rest of the cockpit, so that an error always looks like an error.
14. As an operator, I want no phase shown that the server did not report, so that the cockpit
    can never be more optimistic than the truth.
15. As an operator, I want a reload to show the same states as before it, so that I can trust
    the screen after a refresh.
16. As an operator, I want a second operator looking at the same pool to see the same states,
    so that we can talk about the same slot without disagreeing.
17. As an operator, I want a stopped slot to stay stopped no matter how long it has been
    stopped, so that the interface does not rewrite history while I am not looking.
18. As an operator, I want a draining slot to read as draining and then as waiting for its
    replacement, so that a recycle is visible as a process rather than a disappearance.
19. As an operator, I want a drained slot to come back without me doing anything, so that
    recycling is not mistaken for losing capacity.
20. As an operator, I want every disabled control to name its reason in place, so that a dead
    button never looks like a bug.
21. As an operator, I want those reasons to come from the same rules the server enforces, so
    that the cockpit cannot disable something the server would accept, or offer something it
    would refuse.
22. As an operator, I want the drain control to be genuinely unavailable while draining, so
    that the interface and the server agree about what a second drain means.
23. As an operator, I want to start a slot that is waiting for a runner, so that a request that
    never landed can be retried from the same place.
24. As an operator, I want each command to show queued, delivered, acked or failed, so that
    "sent" is never confused with "done".
25. As an operator, I want a command that is never acknowledged to age into a failure, so that
    the log does not accumulate work that is silently pending forever.
26. As an operator, I want the command log to keep its current ordering and fields, so that
    nothing about reading history changes.
27. As an operator, I want the start dialog prefilled from the pool defaults, so that the
    common case stays one click.
28. As an operator, I want defaults changed in Config not to overwrite a draft I am typing, so
    that a background update never loses my input.
29. As an operator, I want the rotate dialog to describe an exit that still exists, so that I
    never confirm an action against a row that has already gone.
30. As an operator, I want rotate refused with a reason when the allowance is spent, so that a
    failed spend is never mysterious.
31. As an operator, I want a newly added slot to show waiting for supervisor with a start
    action, so that I understand why it is idle and what to do.
32. As an operator, I want removing a slot to ask for confirmation, so that I cannot drop
    capacity by accident.
33. As an operator, I want a saved configuration acknowledged with a toast, so that a save is
    visibly complete.
34. As an operator, I want an ended session to land me on the login card with an explanation,
    so that I am never left reading stale data as if it were current.
35. As an operator, I want the stale-feed banner and last-snapshot time to keep working, so
    that I can judge freshness from any destination.
36. As an operator, I want the feed to reconnect without me reloading, so that a laptop lid or
    a dropped connection does not end my session's usefulness.
37. As an operator, I want keyboard navigation, labelled tables and announced command results
    preserved, so that the refactor does not regress accessibility.
38. As an operator, I want the same behaviour on a narrow screen, so that the inspector and
    dialogs work from a laptop or phone.
39. As a maintainer, I want exactly one definition of which slot transitions are legal,
    imported by both the server and the cockpit, so that the two cannot drift.
40. As a maintainer, I want the slot model testable without a browser, a worker or a network,
    so that illegal transitions are caught in unit tests.
41. As a maintainer, I want a runner event accepted only from the socket that owns that slot,
    so that one slot's actor cannot be written by another slot's runner.
42. As a maintainer, I want a second runner connecting to a slot that already has one to be
    refused, so that two processes cannot own one slot.
43. As a maintainer, I want a command to be acknowledged only by the runner it was delivered
    to, so that an unrelated runner cannot settle another's work.
44. As a maintainer, I want the intermediate states to be visible through the existing browser
    scenario, so that acceptance proves the real surface rather than a mock.
45. As a reviewer, I want the browser acceptance identifiers to stay stable, so that the
    existing scenario extends instead of being replaced.
46. As a reviewer, I want no console errors and no page errors during the flow, so that the
    reactivity is real and not a cascade of recovered exceptions.

## Implementation Decisions

### Vocabulary

Canonical terms are recorded in `GLOSSARY.md`; this spec uses them throughout. The runtime
states replace the current phase concept:

| Runtime state | Means |
|---|---|
| `awaiting-supervisor` | Intent is running and no runner is attached. Carries a deadline when a runner is expected — a dispatch was sent, or a drain expected a recycle — so it can become `lost`. Carries no deadline when the slot was merely added to config. This preserves the operator-approved "waiting for supervisor" label. |
| `building` | A runner socket is attached and it has not reported readiness yet. |
| `holding` | The last report says the slot is ready and leasable. |
| `draining` | Drain accepted and acknowledged; the runner is retiring so its capacity can move on. Intent stays running, so the slot is expected to return to `awaiting-supervisor`. |
| `stopping` | Stop accepted; the runner is shutting down. |
| `stopped` | Intent is stopped and no runner is attached. It no longer decays into anything else. |
| `lost` | A runner was expected and none arrived within the window, or one left and nothing replaced it. |

`offline` is deleted: it currently means "never connected", "runner dropped" and "stopped slot
whose record expired", which are three different things. "Never started" is not a state: a
slot that was added but never dispatched is `awaiting-supervisor` without a deadline.

### Two orthogonal regions

Intent and runtime are independent by design, because a runner event may never overwrite
operator intent. Modelling them as one flat enum would force illegal combinations into
existence; modelling them as two regions makes the invariant structural.

Intent: `running → stopped` on stop or removal from config; `stopped → running` on start or
addition to config. Drain and rotate never touch intent.

Runtime:

| From | Event | To |
|---|---|---|
| awaiting-supervisor | RunnerConnected | building |
| awaiting-supervisor | DeadlineElapsed (a runner was expected) | lost |
| awaiting-supervisor | StopAcked | stopped |
| building | RunnerReported(holding) | holding |
| building | DrainAcked | draining |
| building | StopAcked | stopping |
| building | RunnerDisconnected | lost |
| building | DeadlineElapsed | lost |
| holding | RunnerReported(holding) | holding |
| holding | DrainAcked | draining |
| holding | StopAcked | stopping |
| holding | RunnerDisconnected | lost |
| draining | RunnerDisconnected | awaiting-supervisor (recycle expected) |
| draining | DeadlineElapsed | lost |
| stopping | CommandAcked | stopped |
| stopping | RunnerDisconnected | stopped |
| stopping | DeadlineElapsed | stopped |
| stopped | StartAccepted | awaiting-supervisor |
| lost | StartAccepted | awaiting-supervisor |
| lost | StopAccepted | stopped |

A refused command moves nothing. Acceptance is the transition: validate, then transition, then
dispatch, then persist. This removes the current ordering where intent is written before the
dispatch is refused.

### Three machines, one definition

- **Slot machine** — intent and runtime, one actor per slot, spawned and supervised by a pool
  actor. The pool actor aggregates and owns no policy of its own in this wave.
- **Command machine** — `queued → delivered → acked | failed`, with a deadline on `delivered`
  that resolves to `failed(stale)`. A command is not a slot state and must not be modelled as
  one.
- **Request machine** — `idle → editing → submitting → accepted | rejected | timed-out`, one
  momentary actor per operator action in the browser. It never writes slot state; "Starting…"
  is this actor, not a slot runtime state.

### Authority and placement

- The slot actors live in the pool Durable Object and are the only writer of slot state.
  Persistence is the actor's snapshot; intent, exits, config and the command log stay in the
  same single document.
- The Durable Object's existing periodic alarm narrates `lost` for slots whose deadline
  passed. The external GitHub supervisor keeps its role of re-dispatching when intent is
  running, but the cockpit no longer depends on its cadence.
- The pool publishes, per slot, the actions it would accept and the reason for each refusal,
  derived from the machine's current state. The cockpit renders that list and keeps no rules
  of its own.
- Runner events carry the socket's own slot claim; an event whose claim does not match the
  actor's slot is rejected rather than applied. A second runner connecting to a slot that
  already holds one is refused.

### Wire contract

The slot view gains a runtime state and the accepted-actions list. Desired state stays as it
is, so existing acceptance identifiers keep working. The runner-facing protocol does not
change: the runner does not know the machine exists, and its report and acknowledgement
messages remain the input events.

### Shared definition

The protocol types and the machines live in one shared package consumed by the worker and the
cockpit. The cockpit currently carries a hand-copied mirror of the protocol, which exists only
because there is no shared import path; it is deleted. The machine library is a dependency of
that package, with its React binding in the cockpit and its inspector in development only.

### Delivery order

Each wave ends in a verifiable state, and the third wave is the one that must change no
observable behaviour.

1. **Shared package.** Protocol types move; both projects import them; the mirror is deleted.
   Gate: lint, unit tests, cockpit build and edge checks green with no behaviour change.
2. **Documents and model.** Glossary and state map land; the machines exist with unit tests;
   nothing in production imports them yet.
3. **Server authority.** The pool drives the machine behind the existing HTTP and WebSocket
   surface. Gate: the existing edge checks pass unchanged, plus the new assertions below.
   No observable change except illegal transitions disappearing.
4. **Client projection.** The cockpit renders the server-published runtime state and accepted
   actions; its own rule tables are deleted. Gate: the browser scenario passes and every
   legacy state maps to an equivalent rendering.
5. **Reactive feedback.** Request actors, optimistic button state, dialogs that close on
   acceptance only. Gate: the new browser assertions below.

### Deadlines

Each deadline lives in one constant table and is published with the state, so the cockpit can
say how long a slot has been waiting.

| Situation | Deadline | Why this value |
|---|---|---|
| `awaiting-supervisor`, a runner was expected | 180 s | GitHub queue time is outside our control. A false `lost` is as dishonest as a false wait, so the window is generous and the elapsed time is shown. |
| `building` | 20 min | The build may spawn up to the maximum roots. The deadline exists to catch a stuck runner, not to time out a slow one. |
| `stopping` | 120 s | The runner applies commands between work units, so a stop can arrive while it is mid-loop. |
| `draining` | 10 min | The runner finishes its current root boundary before retiring. |
| A delivered command, slot in `holding` | 120 s | The hold loop applies commands every few seconds. |
| A delivered command, slot in `building` | 20 min | Commands are applied only at root boundaries during the build, so a legitimate acknowledgement can be minutes away. A flat deadline would fail work that will succeed. |

The last two rows are one rule: the acknowledgement deadline is read from the runtime state the
command landed in, not fixed per command.

## Testing Decisions

A good test asserts what an operator or a maintainer can observe: a state that changed through
a public surface, a command the server refused, or something a browser can see and click. It
does not assert component names, internal fields, machine node names, or the shape of a
snapshot beyond what the wire contract promises.

Three seams, reusing what exists wherever possible:

1. **The machine itself** — the highest seam and the primary one. Pure transition tests
   covering every legal edge, every illegal event leaving state untouched, the two regions
   staying independent under runner events, deadlines advanced with mocked timers, and a
   reachability walk asserting no path reaches `holding` without a runner report and none
   reaches `stopped` from a start. Prior art: the pure model tests that already sit beside the
   cockpit's view models, which run under the repo's node test runner with no DOM.
2. **The existing edge checks** — the real worker running locally, already the place where
   command, intent and pruning behaviour is asserted. Extended with: a refused start leaves
   intent unchanged; a dispatched slot with no runner reaches `lost` when the deadline
   elapses; a stopped slot remains stopped past the record-expiry window; a second drain is
   refused rather than accepted; an event claiming the wrong slot is rejected.
3. **The existing browser scenario** — the real cockpit against a real worker over HTTP and
   the live feed, extended rather than replaced, keeping its identifiers. Added: the start
   trigger shows progress and is disabled before the response; the row changes only after the
   server accepts; a refused command keeps the dialog open with its reason; the console and
   page stay error-free.

Deliberately not tested: the machine library's internals, the composition of React
components, and any assertion that would fail if a private helper were renamed.

## Out of Scope

- Pool-level policy: stop-loss, budget transitions, aggregate pool health states. The pool
  actor in this spec aggregates and supervises, nothing more.
- Any change to the runner process, the workflow files, the exit registry, leases or the
  dormant legacy client.
- Boundary authorization: pool-wide pruning with a caller-chosen window, exit registration
  for arbitrary slots, and configuration writes that do not compare timestamps. Tracked in
  `.scratch/pool-authorization/spec.md`: it is a security surface with its own threat model and
  its own assertions, and bundling it would let a state regression hide behind an authorization
  fix.
- A patch-shaped configuration write. Deferred: the danger is the missing timestamp comparison,
  which the authorization spec owns. A patch narrows the window without closing it.
- Moving the last two headline totals to server-side counts. Deferred: it is a display
  correction that ships on its own, and bundling it would add a changed number to a refactor
  whose subject is state honesty.
- New destinations, charts, history over time, multi-user accounts, or a client-side router.
- Mobile-first layout beyond the responsiveness the cockpit already has.

## Further Notes

- The cockpit's earlier specs froze behaviour, including the command lifecycle and the "waiting
  for supervisor" label. They were deleted after implementation and live in git history. This
  spec amends that freeze for slot state only: the label and the `delivered → acked` semantics
  are preserved; the intermediate runtime states between dispatch and holding are new.
- One definition hosted authoritatively on the server is hard to reverse, surprising without
  context and the product of a real trade-off against a browser-only machine, so it is
  proposed as ADR-0002 alongside ADR-0001.
- The state map records two dozen unguarded mutations found while writing this spec. Only the
  ones that would corrupt a slot's model are fixed here; the rest are named in Out of Scope so
  that they are not lost.
- Deadline values are one table in this spec, not scattered constants. The acknowledgement
  deadline reads the state a command landed in, which is why there is no single number for it.
- Decisions taken when this spec was finalised: boundary authorization is its own spec; three
  test seams are kept (machine, existing edge checks, existing browser scenario) because seams
  two and three already exist and this adds no new harness; "lost" stays the operator-facing
  word; ADR-0002 records the shared authoritative machine.
