# 40: A copied comment misattributes the template; the View options icon half is not a Slots defect

**What to build:** The comment that explains the table's gutter names the mechanism that produces it, and the View options trigger keeps the template's chevron.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Slots
Source finding: Slots-F15, R12
Pass: first

## Acceptance criteria

- [ ] The View options trigger still renders its trailing chevron at 1440x900 and 390x844. Proven by a browser render of Slots; no testid exists for the View options trigger, so one would need adding.
- [ ] The comment no longer attributes the gutter to the template. Proven by reading `web/src/SlotTable.tsx` after the change.

## Problem

Two halves, one of which the render reverses.

1. **Comment (open).** `web/src/SlotTable.tsx:746-747` says "The template's 16px
   gutter is deliberate: the table bleeds to the edges and re-applies this inset
   to its first and last cells", but `table-page` does the opposite,
   `<LayoutContent role="main" padding={0}>` with the padding moved to a plain
   `VStack` that publishes nothing
   (`/tmp/opencode/astryx-templates/table-page/page.tsx:864-871`, `:142-156`).
   The behaviour the comment describes is real, but it comes from
   `LayoutContent` publishing `--container-padding-inline-*` for `Table` to
   read, not from the template.
2. **Icon (closed).** The View options trigger uses `ChevronDownIcon`
   (`web/src/SlotTable.tsx:737`) where the sibling uses `ViewColumnsIcon`
   (`web/src/ExitTable.tsx:1023`). R12 reverses the finding: `table-filter`'s
   own trigger is
   `Button label="View options" variant="ghost" size="sm" endContent={<Icon icon={ChevronDownIcon} size="sm"/>}`
   (`/tmp/opencode/astryx-templates/table-filter/page.tsx:4014-4022`), exactly
   what Slots renders. Slots matches the shipped template; Exits is the outlier.

## Reference

- `app-slots-1440.png` shows the chevron trigger; `app-exit-inspector-1440.png`
  shows the columns icon on the same control (x≈1395).
- The template is the accepted yardstick for this screen (spec decision 16).

## Fix

Reword the comment at `web/src/SlotTable.tsx:746-747` to name the mechanism,
`LayoutContent` publishes `--container-padding-inline-*`; `Table` reads it to
bleed and re-insets its outer cells.

Do **not** change the View options icon. That half is closed by R12 and belongs
to the Exits audit (range `50-69`), which owns the outlier.

## Behaviour change

No.

## Verify

- The comment no longer attributes the gutter to the template.
- The View options trigger still renders `ChevronDownIcon`.

## Not verified

- The View options popover's open state was never captured
  (`web/src/SlotTable.tsx:645-674`), so its content is not inspected.
- `table-filter` was never rendered; the icon comparison is a source reading
  plus the two app shots (spec decision 22).
