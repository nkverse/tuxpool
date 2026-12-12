# 96: The Inventory list has no closing divider after its last row

**What to build:** The Inventory list closes with a divider under its last row, as the Defaults panel's rows do.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Config
Source finding: config.md Rendered evidence D5
Pass: second

## Acceptance criteria

- [ ] With 3 slots and with 1 slot at 1440x900, a divider renders below the last Inventory row. Proven by browser renders of both states; no testid exists for the divider, so one would need adding.

## Problem

The slot list asks for `hasDividers` (`web/src/ConfigEditor.tsx:299`), which draws rules between items only, so nothing
closes the list. In `app-config-1440.png` and `app-config-fresh-1440.png` the last label sits at y318–327 with no divider
below it, while `settings-sidebar-1440.png` closes its last row with a rule at y651.

The Defaults panel already does close its rows: `SettingsRow` emits a `Divider` for every row
(`web/src/ConfigEditor.tsx:566`), measured at y468 in `app-config-defaults-1440.png`.

## Reference

- `component List --props`, `hasDividers`: "Show dividers between items".
- The template's `InfoRowItem` / `ExpandableRow` each emit their own `Divider`
  (`settings-sidebar/page.tsx:137`, `:194`), which is why its lists close.

## Fix

Render `<Divider />` immediately after the `</List>` at `web/src/ConfigEditor.tsx:335`, inside the non-empty branch at
`:296`, matching the trailing divider the Defaults rows already have.

## Behaviour change

Yes, a rule closes the slot list.

## Verify

- Re-render with 3 slots and with 1 slot and confirm a divider below the last row in both.

## Not verified

- The interaction with issue 94's `edge="flush"`, where the divider stops, was not measured; land the two together and
  check the result.
- The zero-slot `EmptyState` branch (`web/src/ConfigEditor.tsx:290-295`) has no list and needs no divider; it was never
  rendered.
- Only 1440 was captured for the Inventory list.
