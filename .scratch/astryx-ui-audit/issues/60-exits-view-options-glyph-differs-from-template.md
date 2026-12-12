# 60: The "View options" trigger ends in a columns icon where `table-filter` ends in a chevron, leaving `ChevronDownIcon` imported and unused

**What to build:** The Exits "View options" trigger ends in the template's chevron, and the unused chevron import is gone.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Exits
Source finding: Exits-F11 (dead import); exits.md Rendered evidence R3
Pass: second

## Acceptance criteria

- [ ] At 1440x900 and 390x844 the View options trigger's trailing glyph is a chevron at the position measured today. Proven by a browser render of Exits; no testid exists for the trigger, so one would need adding.
- [ ] `npm run lint` passes and no `ChevronDownIcon` import is left unused. Proven by `npm run lint`.

## Problem

One swap, two symptoms.

- **The glyph.** The "View options" trigger is the same ghost `Button` at the same size as the template's,
  with a different trailing icon: the app ends it in `ViewColumnsIcon` (`web/src/ExitTable.tsx:1019-1024`,
  visible at x≈1398 in `app-exits-1440.png`), while `table-filter` ends its trigger in `ChevronDownIcon`
  (`table-filter/page.tsx:4014-4022`).
- **The dead import.** `ChevronDownIcon` is still imported at `web/src/ExitTable.tsx:44` and never
  referenced, the only occurrence of the name in the file is that import line. `npm run lint` (typecheck +
  knip) passes, so neither gate catches it. The other two icon imports are used, both through Astryx icon
  surfaces: `XMarkIcon` in `IconButton icon={<Icon icon={XMarkIcon} size="sm" />}` (`:791-798`) and
  `ViewColumnsIcon` in the trigger (`:1019-1024`).

Neither `table-page` nor `table-inbox` has a View options trigger, so the glyph is comparable only to
`table-filter`.

## Reference

Spec decision 16 makes `table-filter` the yardstick for this screen (issue 43), so the glyph is a real
difference from the template, and the dead import is its residue.

## Fix

A person picks one; the two options resolve both symptoms:

- **(a) Restore the template's chevron**, `endContent={<Icon icon={ChevronDownIcon} size="sm" />}` at
  `:1023`. The import at `:44` stays and the dead-import half disappears.
- **(b) Keep `ViewColumnsIcon`**, which names what the popover actually controls (columns and density,
  `:728-767`), delete `ChevronDownIcon` from the import list at `:43-47`, and add a comment saying the glyph
  is a deliberate, documented divergence from the template:

  ```tsx
  import { ViewColumnsIcon, XMarkIcon } from "@heroicons/react/24/outline";
  ```

Not `ready-for-agent`: the choice is a visual judgement about what the trigger should signify, and the
popover it opens was never captured.

## Behaviour change

Yes, under (a): the trigger's trailing glyph changes from a columns icon to a chevron. No visual change
under (b); the import list shrinks.

## Verify

- Render the Exits masthead at 1440 and 390 and compare the trigger's trailing glyph and position with
  `app-exits-1440.png` (glyph at x≈1398).
- `npm run lint` must stay green, and `grep -n ChevronDownIcon web/src/ExitTable.tsx` must return nothing
  under (b) or exactly the import plus the trigger under (a).

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

The popover itself was never captured at any width, so how the trigger reads against its open state is
unknown. `table-filter` was never rendered, so its chevron trigger is a source reading (decision 22). At 390
the trigger sits on its own line (y≈220 in `app-exits-390.png`); the glyph was not measured there.

## Decision

Decided in the implementation pass (user delegated): Restore the template chevron as endContent
ChevronDownIcon at small size on the View options trigger, and remove the now unused ViewColumnsIcon
import.
