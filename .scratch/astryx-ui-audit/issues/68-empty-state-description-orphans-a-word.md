# 68: The empty state's description wraps to three lines and orphans a single word

**What to build:** The empty command log's description wraps without orphaning a single word on its last line.

**Blocked by:** 66

**Status:** ready-for-agent

Severity: low
Screen: Commands
Source finding: commands.md Rendered evidence E2 (the copy half of Commands-F4)
Pass: second

## Acceptance criteria

- [ ] At 1440x900 the last line of the description in `[data-testid="commands-empty"]` is not a single word. Proven by a browser render of the empty state after ticket 66 lands.
- [ ] The same copy at 390x844 does not orphan a word either. Proven by a render at that width.

## Problem

In `app-commands-empty-1440.png` the empty state's description wraps to three lines inside a ~340px
measure and leaves a one-word last line, "slot.", 19px wide at x 860→879. The copy is
`web/src/CommandLog.tsx:65`:

> "Issued commands appear here with their delivery status and the runner's result. Use the Start,
> Stop, Drain or Rotate actions on a slot."

E2 separates the causes: the compact variant's inline padding narrows the measure (issue 66), but
the copy is long enough that the orphan survives dropping `isCompact`, the measure only widens to
360px. So this is a copy-length problem, not only a variant problem.

## Reference

- The empty state is a full page block (`web/src/CommandLog.tsx:60-67`), not a constrained area, so
  there is no width budget that justifies the long sentence.
- The Slots empty state keeps its description to one sentence and moves the next step into an
  `actions` Button (`web/src/SlotTable.tsx:750-761`); the Exits one does the same
  (`web/src/ExitTable.tsx:1048-1053`).

## Fix

Pending the copy decision. The audit's proposal is to drop the second sentence, which is the
next-step guidance that issue 67 handles as an action rather than as prose:

```tsx
description="Issued commands appear here with their delivery status and the runner's result."
```

If the operator wants the guidance to stay in prose, it has to be cut somewhere else, the decision
is editorial, so it is not made here.

## Behaviour change

Yes, once the copy is chosen: the empty state reads as two lines instead of three, with no orphaned
last word.

## Verify

- Re-render the empty Commands destination at 1440×900 after issue 66 lands (default variant, 360px
  measure) and confirm the last line is not a single word.
- Check the same copy at 390 once the empty state is rendered there (never captured, E5).

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- The empty state at 390 was never rendered (E5).
- Whether the orphan survives at the default variant's 360px measure is E2's reading of the current
  render, not a measurement of the fixed state.

## Decision

Decided in the implementation pass (user delegated): Shorten the empty-state description to its
first sentence only, stating that issued commands appear there with delivery status and runner
result. The dropped second sentence job is taken over by the ticket 67 button, and this applies
after ticket 66 removes isCompact.
