# 27: The Summary line shrinks its text, is built from nested ad-hoc flexboxes, and orphans its separator

**What to build:** The Summary line reads at the table's body size, and at phone width it wraps between whole metrics so no wrapped row starts with a separator.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Slots
Source finding: Slots-F6, R3
Pass: first

## Acceptance criteria

- [ ] At 1440x900 the label and value bands inside `[data-testid="pool-summary"]` measure the table's body size (13px), not 8px. Proven by a browser render of Slots.
- [ ] At 390x844 and at 768px the line wraps between whole metrics and no wrapped row begins with a separator. Proven by renders at both widths.
- [ ] `[data-testid="pool-summary"]` and the per-metric value test ids inside it still resolve. Proven by `npm run e2e:browser`.

## Problem

`web/src/SlotTable.tsx:162-189` builds the Summary line from fourteen
`Text type="supporting"` nodes inside two nested `HStack`s per metric, with a
`·` glyph as the separator (`:170-173`).

Measured: in `app-slots-1440.png` the glyph band measures 8px for labels **and**
values, against 13px for the table's own body text; `table-page-1440.png`'s
equivalent facts measure 10px for the label and 13px for the value, i.e. the
value is body size. At 390 (`app-slots-390.png`) the line wraps to three rows
and rows 2 and 3 begin with the `·` separator ("· Changes spent 8 · Allowance
left 100", "· Duplicates removed 0"), an orphaned separator at a wrap point.

## Reference

- `docs layout/structure`: "Leave body copy at its defaults; demote by weight
  and color, not size", "Support: step to the secondary color, not to a smaller
  size", "x Grey and shrink body copy, so a whole region reads as secondary
  metadata", and "x Flexbox soup: nested ad-hoc flexboxes instead of Grid,
  Layout, Section, or FormLayout".
- The template's own totals idiom is `TotalRow`
  (`/tmp/opencode/astryx-templates/table-page/page.tsx:765-789`): default-type
  `Text`, `color="secondary"` for muted, `weight="semibold"` for strong,
  `hasTabularNumbers`. `table-filter` has no summary line at all.
- `MetadataList orientation="horizontal"` is not the fix: `GLOSSARY.md:192-194`
  defines the Summary line as one line and says to avoid a "stat strip".
- No 0.7.17 doc governs the composition of a one-line summary of aggregates, so
  this rests on `docs layout/structure` and the template idiom.

## Fix

In `PoolSummary` (`web/src/SlotTable.tsx:162-189`):

1. Drop `type="supporting"` from all fourteen `Text` nodes; keep
   `color="secondary"` on labels and `weight="semibold" hasTabularNumbers` on
   values.
2. Flatten to a single `HStack gap={3} vAlign="center" wrap="wrap"` of
   label/value pairs instead of one nested `HStack` per metric.
3. Keep the `data-testid` on each value `Text` (`pool-summary` on the outer
   `HStack` and the per-metric test ids are used by the browser scenario).

Open choice a person must make: the separator. R3 shows the `·` glyph orphans
at a wrap point at 390. Either keep the glyph and accept the orphan, or replace
it with `<Divider orientation="vertical" />`, which would orphan the same way,
or restructure so a wrap never starts with a separator. The fix cannot be
completed until that is decided.

## Behaviour change

No. Same figures, same order, same test ids; the text returns to body size and
the wrapping is unchanged in kind.

## Verify

- At 1440x900 the Summary line's label and value bands measure the table's body
  size (13px), not 8px.
- At 390x844 the line wraps between whole metrics and no wrapped row begins
  with a separator.
- At 768px the wrapping still breaks between whole metrics.
- `npm run e2e:browser` still finds `[data-testid="pool-summary"]` and the
  per-metric value test ids.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- Whether a `Divider` reads better than the glyph at a wrap point, not
  rendered either way.
- `table-filter`'s frame has no Summary line, so there is no scaffolded
  template counterpart to compare against.

## Decision

Decided in the implementation pass (user delegated): In PoolSummary drop the supporting type from
all fourteen Text nodes, keeping secondary colour on labels and semibold tabular values, and flatten
to one wrapping HStack of per-metric HStack units. Delete the separator nodes entirely so no wrap
can orphan a separator, keeping all testids unchanged.
