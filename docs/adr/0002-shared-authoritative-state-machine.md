# One authoritative state machine, shared by the Pool server and the cockpit

Slot state is decided in two places today: the pool core (originally in the Durable Object,
now in the self-hosted Node Pool server) enforces it and the cockpit re-implements it for its
buttons. They have already diverged. We will keep one state-machine definition in a shared
package, host it authoritatively in the Pool core, and have the server publish both the
runtime state and the actions it would accept, so the cockpit renders a decision instead of
making one.

## Considered Options

- **A machine in the browser only.** Rejected. It would be a third implementation of the same
  rules, and illegal states would survive a reload because the authority is still the server.
  It also cannot make a table, an inspector and a dialog agree unless the server narrates.
- **A hand-written transition table, no library.** Cheaper, and testable in the same style as
  the repo's other pure models. Rejected because a slot has two orthogonal regions (intent and
  runtime) and the system needs one long-lived actor per slot plus short-lived actors per
  operator action. That is the case parallel states and actor spawning exist for; hand-rolling
  it means re-building the parts of the library that matter while calling it "simpler".
- **A machine on the server only, with a passive client.** Rejected. The button must show
  progress in the half-second before the server answers, and a passive client cannot do that
  without inventing state locally anyway.

## Consequences

- The protocol types move into a shared package. The cockpit's hand-copied mirror of them
  exists only because there is no shared import path, and it is deleted.
- The wire contract grows: a slot carries a runtime state and an accepted-actions list. The
  runner-facing protocol does not change; the runner still only reports and acknowledges.
- The machine's persisted snapshot must be versioned against the document shape that exists
  today, so an old document still loads.
- Two npm projects gain a build coupling they did not have. That is the cost of deleting the
  second brain, and it is why this is recorded: a future reader will otherwise wonder why a
  four-dependency cockpit pulled in a state-machine library.
