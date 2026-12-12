# 26: The Inspector is unmounted when nothing is selected, so the content region resizes

**What to build:** The Inspector stays docked whether or not a slot is selected, so the table keeps one width and the content region stops resizing on every open.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: medium
Screen: Slots
Source finding: Slots-F5, R9
Pass: first

## Acceptance criteria

- [ ] With nothing selected at 1440x900 the panel is docked and the table width equals its width with a row open. Proven by a browser render of Slots before and after opening `[data-testid="slot-row-slot-0"]`; no testid exists for the docked empty panel, so one would need adding.
- [ ] The docked empty state reads "No slot selected" with its description, and `[data-testid="slot-detail-handle"]` still resizes the panel. Proven by the same render.
- [ ] At 390x844 the Inspector is still a bottom sheet. Proven by a render at that width.

## Problem

`web/src/SlotTable.tsx:624-643` returns `undefined` for `detailPanel` whenever
`detailBody === null`, and `web/src/SlotTable.tsx:681` passes it as the
`Layout`'s `end` slot. With nothing selected the table spans the full 1140px
content width and no panel exists; opening a row narrows the table to 820px.
The content region therefore resizes by 320px on every open
(`app-slots-1440.png` against `app-slot-inspector-1440.png`).

## Reference

- `docs layout/side-panels`: "Render an EmptyState when nothing is selected, so
  the region never collapses".
- The `incident-console` template follows it:
  `<LayoutPanel width={inspectorPanel.size} padding={0} role="complementary" label="Incident details">{inspector ?? <EmptyState title="No incident selected" description="Select an incident to see details and timeline." icon={…} isCompact />}</LayoutPanel>`
  (`/tmp/opencode/astryx-templates/incident-console/page.tsx:664-677`).

## Fix

On a wide surface always render the `ResizeHandle` + `LayoutPanel`, and when
`activeSlot === null` render
`<EmptyState title="No slot selected" description="Select a slot to see its details and actions." isCompact />`
in place of `detailBody` inside the panel at
`web/src/SlotTable.tsx:634-641`. The compact branch
(`web/src/SlotTable.tsx:625`, `web/src/SlotTable.tsx:795-806`) is unchanged.

A person must decide this before it is implemented: a permanently docked empty
Inspector costs 320–560px of table width on every visit to the screen.

## Behaviour change

Yes, before: the table spans the full width until a row is opened, then
reflows narrower; after: the panel is always docked and the table keeps one
width.

## Verify

- With nothing selected at 1440x900, the panel is docked and the table width
  equals its width with a row open.
- The docked empty state reads "No slot selected" with its description, and the
  `ResizeHandle` still resizes the panel.
- At 390x844 nothing changes: the Inspector is still a `BottomSheet`
  (`app-slot-inspector-390.png`).
- Opening and closing a row no longer changes the table's width.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- `incident-console` was not rendered, so the template half of the reference is
  source-only.
- The cost of a docked panel on the table's own column widths at 1024px was not
  measured.

## Decision

Decided in the implementation pass (user delegated): No change will be made: accept the Inspector
unmounting and the region resizing as they stand. Slots was scaffolded from table-filter, which
unmounts its detail panel identically, so the app matches its yardstick and the incident-console
template does not override the scaffold. Docking an empty panel would also permanently tax the table
width the fit assertion depends on.
