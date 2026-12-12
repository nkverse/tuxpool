# 74: `CommandsDestination` is a pass-through wrapper that adds no frame, props or behaviour

**What to build:** The Commands Destination is either the component the shell imports directly, or a wrapper whose reason to exist is documented.

**Blocked by:** 01, 63, 67

**Status:** ready-for-agent

Severity: low
Screen: Commands
Source finding: Commands-F9 (wrapper half)
Pass: second

## Acceptance criteria

- [ ] The shell still renders the Commands Destination and `[data-testid="command-row"]` resolves. Proven by `npm run e2e:browser`.
- [ ] If the wrapper stays, its convention is written where an agent will read it, in `web/AGENTS.md`. Proven by reading that file.

## Problem

`web/src/CommandsDestination.tsx:14-19` forwards `snapshot` and `staleBanner` unchanged to
`CommandLog` from its only caller, `web/src/CockpitShell.tsx:310`. The wrapper adds no frame, no
props and no behaviour, it is a rename of the component the shell already imports.

Its reason to exist is shrinking: issue `01-stale-feed-banner-not-in-appshell-slot.md` deletes
`staleBanner` from `web/src/CommandsDestination.tsx:11,16,18`, leaving `snapshot` as the only
forwarded prop. Issue 67 would add a third prop (`onOpenSlots`) if a next-step action is wanted, so
this is the moment to decide the wrapper's shape.

The duplicated entry branches that the same finding flagged
(`web/src/CommandTimeline.tsx:80-188`, the same marker, action, slot, status and result rendered
twice) are resolved by issue 63, which folds them into one `ListItem` composition, they are not a
separate issue.

## Reference

- `astryx docs is-my-code-good`, Code health, "no dead code or wrapper hides a finding".
- `ExitsDestination` and `ConfigDestination` are referenced the same way from the shell, so the
  wrapper may be the app's Destination convention, in which case it should be documented rather
  than deleted. This was **not established**: `CockpitShell.tsx` was read only around the Commands
  call.

## Fix

Pending the answer. Either:

1. Inline `CommandLog` at `web/src/CockpitShell.tsx:310` and delete
   `web/src/CommandsDestination.tsx`; or
2. Keep the wrapper and document it as the Destination convention in `web/AGENTS.md`, saying what a
   Destination wrapper is for.

The extensionless import at `web/src/CommandsDestination.tsx:5` is a separate, repo-wide problem owned
by issue `75-extensionless-component-import.md`.

## Behaviour change

No. Nothing rendered or interactive changes either way.

## Verify

- If option 1, confirm the shell still renders the Commands destination and that no import of
  `CommandsDestination` is left behind.
- If option 2, confirm the convention is written where an agent will read it (`web/AGENTS.md`).

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question:** do the other Destinations use the same wrapper shape? That decides delete
  versus document, and it was not established from source.

## Decision

Decided in the implementation pass (user delegated): Keep the wrapper because it follows the app-
wide destination convention, with sibling wrappers adapting snapshot and shell callbacks to their
screen and Slots computing totals. After tickets 01 and 67 it forwards snapshot plus callback like
its siblings, and the convention is recorded in web/AGENTS.md with no behaviour change.
