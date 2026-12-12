# 36: The Inspector opens at 320px, below the documented range and 60px narrower than Exits

**What to build:** The Inspector opens at the same width as the Exits Inspector, so its content has the room the documented range expects.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Slots
Source finding: Slots-F11, R8
Pass: first

## Acceptance criteria

- [ ] With a row open at 1440x900 the panel measures about 379px, matching Exits. Proven by a browser render with `[data-testid="slot-detail"]` open.
- [ ] `[data-testid="slot-detail-handle"]` still drags between 320 and 560. Proven by the same render.

## Problem

`web/src/SlotTable.tsx:205-209` sets `defaultSize: 320, minSize: 320,
maxSize: 560`, so the Inspector opens at the bottom of the recommended range
and below its floor.

Measured: in `app-slot-inspector-1440.png` the panel divider is at x=1120 and
the panel is 1121..1440 = **319px**; in `app-exit-inspector-1440.png` the
divider is at x=1060 and the panel is **379px**.

## Reference

- `docs layout/side-panels`: "Recommended panel width: 340–420", with the fixed
  example `width={380}`.
- `incident-console` uses 380/320/480
  (`/tmp/opencode/astryx-templates/incident-console/page.tsx:512-516`),
  `table-filter` uses 380/320/560
  (`/tmp/opencode/astryx-templates/table-filter/page.tsx:2236-2240`), and the
  sibling Exits uses 380/320/560 (`web/src/ExitTable.tsx:417-421`).
- `docs layout` sanctions raw pixels for structural widths, so the literal
  numbers are documented props and not a styling finding; only the value is.

## Fix

In `web/src/SlotTable.tsx:205-209` change `defaultSize: 320` to
`defaultSize: 380`, keeping `minSize: 320` and `maxSize: 560`, so Slots matches
Exits and both templates.

## Behaviour change

Yes, the Inspector opens 60px wider, and the table's width with a row open
drops by 60px (see issue 26, which is the separate question of whether the panel
should be docked at all).

## Verify

- With a row open at 1440x900 the panel measures ~379px, matching
  `app-exit-inspector-1440.png`.
- The resize handle still drags between 320 and 560.
- The Inspector's content (actions, field list, Recent commands) still fits;
  `app-slot-inspector-390.png`'s sheet at 390 is unaffected.

## Not verified

- Whether the wider panel pushes any Inspector content into wrapping at 1024px,
  not captured.
