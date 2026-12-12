# 64: The compact command entry is never selected, so the full entry renders at phone width

**What to build:** At phone width the command log renders the compact row, so the full entry no longer renders at a width it does not fit.

**Blocked by:** 63

**Status:** ready-for-agent

Severity: high
Screen: Commands
Source finding: Commands-F2; commands.md Rendered evidence N10, N11
Pass: second

## Acceptance criteria

- [ ] At 390x844 and at 1024x768 with a coarse pointer, the Commands Destination renders the compact entry, the result clamps, and nothing overflows. Proven by browser renders at both widths; `[data-testid="command-row"]` must still resolve.
- [ ] The issuer is either still visible on the compact row or the decision records that it is not. Proven by the same renders.

## Problem

`CommandTimeline` already has a compact entry, 28px marker, no card, result clamped to two lines
(`web/src/CommandTimeline.tsx:80-128`), but `isCompact` is a caller-only prop that defaults to
`false` (`web/src/CommandTimeline.tsx:70-75`). The Commands destination's only call omits it
(`web/src/CommandLog.tsx:69`); the only call that sets it is the slot Inspector
(`web/src/SlotTable.tsx:617`).

Nothing on the destination reads the app's own breakpoint. `web/src/table-view.ts:7-8` defines
`COMPACT_SURFACE_QUERY` as "the surface breakpoint where a docked inspector becomes a sheet", and
both sibling Destinations read it (`web/src/SlotTable.tsx:204`, `web/src/ExitTable.tsx:422`), so the
Commands destination is the one screen without a responsive contract.

N10 confirms it at the breakpoint: in `app-commands-390.png` the entry is the **full** variant,
40px marker, muted card, meta row below it, pixel-identical in structure to
`app-commands-1440.png`. The compact variant never appears on the destination. N11 shows what the
full variant costs at 390: the result wraps rather than truncates (no `maxLines` in the full
branch, `web/src/CommandTimeline.tsx:158-165`), so a long result grows the card from 68px to 88px.

## Reference

- `web/src/table-view.ts:7-8`, `COMPACT_SURFACE_QUERY = "(max-width: 768px), (max-width: 1024px) and (pointer: coarse) and (hover: none)"`.
- `useMediaQuery(query, serverDefault?)` is exported from `@astryxdesign/core/hooks`
  (`web/node_modules/@astryxdesign/core/dist/hooks/index.d.ts:31`); the app already calls it this
  way at `web/src/ExitTable.tsx:41,422` and `web/src/SlotTable.tsx:49,204`.
- `astryx docs layout/responsive`, "Write the responsive contract down for every region before you
  call the layout done"; anti-pattern "Wire a breakpoint in CSS that the contract comment never
  mentions".

## Fix

Pending the answer below. If the answer is "wire it as the siblings do":

1. In `web/src/CommandLog.tsx`, import `useMediaQuery` from `@astryxdesign/core/hooks` and
   `COMPACT_SURFACE_QUERY` from `./table-view.ts`, read
   `const isCompactSurface = useMediaQuery(COMPACT_SURFACE_QUERY)` and pass it down,
   `<CommandTimeline rows={rows} hasSlot hasTestIds isCompact={isCompactSurface} />`
   (`web/src/CommandLog.tsx:69`).
2. Add `wrap="wrap"` to the meta `HStack` (`web/src/CommandTimeline.tsx:168`) and to the
   action/slot `HStack` (`:145`) so a long issuer or slot name cannot push the row sideways.

Land issue 63 first: it folds the two branches into one composition, and this issue then becomes a
density choice on that single row rather than a second code path.

## Behaviour change

Yes, if the answer is "wire it". Before: the full entry at every width. After: at `(max-width:
768px)`, or `(max-width: 1024px) and (pointer: coarse) and (hover: none)`, the Commands destination
renders the compact entry.

**Blocking question, must `issuerLabel` survive at narrow width?** The compact branch does not
render it (`web/src/CommandTimeline.tsx:99-114` against `:168-184`), so switching the destination to
compact drops "who issued this" at phone width. Nothing catches that today: the scenario's
narrow-width block only asserts no horizontal overflow (`scripts/cockpit-scenario.mts:1828-1856`),
while the issuer assertion (`scripts/cockpit-scenario.mts:1576-1584`) runs at desktop width. If the
issuer must survive, the compact row has to carry it (issue 63's `endContent` already does).

## Verify

- Render the Commands destination at 390×844 and at 1024×768 with a coarse pointer, and confirm the
  compact entry appears, the result clamps, and nothing overflows.
- Confirm the rendered fit at 390, the compact variant has never been rendered on the destination.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- The compact variant was read in source only; `app-commands-390.png` shows the full variant.
- The Inspector's compact usage (`web/src/SlotTable.tsx:617`) was judged only as a caller.
- The scenario was not run for this screen.

## Decision

Decided in the implementation pass (user delegated): After ticket 63, wire the compact entry like
its siblings: CommandLog reads the shared compact query and passes isCompact to the single
composition with results clamped to two lines when compact. Keep the issuer in the trailing meta
with wrapping enabled, as is the status word, because no group header names the status here, and
leave the Inspector caller unchanged.
