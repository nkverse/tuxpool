# 67: The Commands empty state describes a next step but offers none

**What to build:** The empty command log offers a control that takes the operator to Slots, where the actions it describes live.

**Blocked by:** 01

**Status:** ready-for-agent

Severity: medium
Screen: Commands
Source finding: Commands-F4 (next-step half); commands.md Rendered evidence E3
Pass: second

## Acceptance criteria

- [ ] In the empty Commands Destination at 1440x900 and 390x844, `[data-testid="commands-empty"]` shows an action that navigates to Slots and reads as secondary. Proven by a browser render of the empty state; no testid exists for the action, so one would need adding.
- [ ] `[data-testid="commands-empty"]` still resolves after the change. Proven by `npm run e2e:browser`.

## Problem

The empty state is title plus description only, no `icon` and no `actions`
(`web/src/CommandLog.tsx:62-67`). The description tells the operator where to go ("Use the Start,
Stop, Drain or Rotate actions on a slot") but the screen offers no control that takes them there.

E3 reads it in `app-commands-empty-1440.png`: the block is title and description with no glyph and no
button. Both siblings give the empty state a next step, Slots offers "Open Config"
(`web/src/SlotTable.tsx:750-761`, `data-testid="open-config-empty"`) and its no-match state offers
"Clear filters" (`:763-776`); Exits' no-match state does the same
(`web/src/ExitTable.tsx:1054-1062`). The template's `EmptyState` also carries an `actions` Button
(`pages/table-page/page.tsx:941-951`), though that state was never rendered (E3, template side `not
captured`).

## Reference

- `astryx component EmptyState --dense`, `actions`: "Optional action buttons displayed below the
  description"; `icon`: "Optional icon or illustration displayed above the title", rendered
  decorative (`aria-hidden`).
- The same shape is already open on Slots for the no-match state: issue
  `31-no-match-empty-state-lacks-icon-and-primary-action.md`. This issue is the Commands instance,
  not that one.

## Fix

Pending the answer below. If a next step is wanted:

```tsx
<EmptyState
  title="No commands yet"
  description="…"
  actions={
    <Button label="Open Slots" variant="secondary" onClick={onOpenSlots} />
  }
  data-testid="commands-empty"
/>
```

The navigation callback belongs to the shell, not to the log: `CommandsDestination` would need an
`onOpenSlots` prop threaded from `web/src/CockpitShell.tsx:310-320` through
`web/src/CommandsDestination.tsx:8-19` into `web/src/CommandLog.tsx:19-24`. That widens the wrapper's
props, so decide it together with issue 74 (which asks whether the wrapper should exist at all) and
note that issue 01 deletes the wrapper's other prop, `staleBanner`.

## Behaviour change

Yes, if the action is added: the empty state gains a control. The `icon` question is left out of
this issue, the empty state has no icon today and none is proposed.

## Verify

- Render the empty Commands destination at 1440×900 and 390×844 and confirm the action appears,
  reads as secondary, and navigates to Slots.
- Confirm `data-testid="commands-empty"` still resolves (`scripts/cockpit-scenario.mts:1181`).

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question:** is a cross-Destination action wanted on this screen? Adding it touches the
  shell and the Destination wrapper, which are outside this screen's audit.
- No rendered template empty state exists to compare against (E3), and the empty state at 390 was
  never captured (E5).

## Decision

Decided in the implementation pass (user delegated): Add an Open Slots secondary Button action to
the empty EmptyState with testid open-slots-empty, threading a new onOpenSlots prop from shell
through CommandsDestination to CommandLog. Use the goToView helper from ticket 10 if landed,
otherwise the view-state setter, and leave the commands-empty testid unchanged.
