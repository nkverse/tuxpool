# 37: The Slots content region is unlabelled while Exits names its own

**What to build:** A screen-reader user hears the Slots content region named "Slots", as Exits already names its own.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Slots
Source finding: Slots-F12
Pass: first

## Acceptance criteria

- [ ] The Slots scroll region's accessible name reads "Slots". Proven by reading the accessibility tree on the Destination opened through `[data-testid="destination-slots"]`.
- [ ] `npm run lint` and `npm test` pass. Proven by `npm run lint` and `npm test`.

## Problem

`web/src/SlotTable.tsx:748` renders `<LayoutContent padding={4}>` with no
`label`, so the scrolling region falls back to the default "Content" while the
sibling names its own.

## Reference

- `component LayoutContent --dense`: `label` is the "Accessible label for
  landmark element; also names the region while it scrolls (default 'Content')".
- `web/src/ExitTable.tsx:1046` passes `label="Exits"`.
- `role="main"` is not missing: `AppShell/AppShell.tsx:1271` already renders the
  main landmark for the whole Cockpit, and the duplicate-`main` question belongs
  to Login.

## Fix

`web/src/SlotTable.tsx:748` → `<LayoutContent padding={4} label="Slots">`.

## Behaviour change

No.

## Verify

- The Slots region is named "Slots" in the accessibility tree, matching Exits.
- `npm run lint` and `npm test` pass.

## Not verified

- No accessibility tree was inspected; the claim rests on the component doc and
  the sibling's source.
