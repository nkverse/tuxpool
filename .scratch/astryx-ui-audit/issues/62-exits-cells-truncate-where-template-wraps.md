# 62: Cells truncate where `table-filter` wraps, so the 220-character address is cut mid-string

**What to build:** A long exit address is readable in the table instead of being cut mid-string, and the Inspector's own wrapping is unchanged.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Exits
Source finding: exits.md Rendered evidence R1
Pass: second

## Acceptance criteria

- [ ] At 1440x900 and 390x844 the 220-character address in `[data-testid^="exit-row-"]` is not cut mid-string under the chosen setting. Proven by a browser render of the seeded table.
- [ ] In `[data-testid="exit-inspector"]` the long address still wraps without overflowing the panel. Proven by the same render.

## Problem

The `Table` sets `textOverflow="truncate"` (`web/src/ExitTable.tsx:1076`), so the 220-character address in
the seeded fixture renders as `198.51.100.4211111111111111111111…` in `app-exits-1440.png`.

`table-filter` sets `textOverflow="wrap"` at the Table level (`table-filter/page.tsx:4543`), so the same row
would run to roughly seven lines.

## Reference

Spec decision 16 makes `table-filter` the yardstick (issue 43), so this is a real difference from the
template, but a defensible one: one row would otherwise be about 250px tall, and the truncation is what
keeps row height uniform in `app-exits-1440.png`. Nothing in the screen says so; the only nearby comment
(`:1044-1045`) explains the 16px gutter, not the overflow.

## Fix

A person decides:

- **(a)** keep `textOverflow="truncate"` and record the reason next to it, the row height must stay uniform
  because the address column carries a 220-character value;
- **(b)** switch to `textOverflow="wrap"` to match the template, accepting multi-line rows.

Not `ready-for-agent`: the trade is a visible one (uniform row height versus an address that can be read in
full), and the wrap variant was never rendered.

## Behaviour change

Yes, under (b): rows with long addresses grow to several lines, the row pitch stops being uniform, and the
visible row count at 1440 drops. No change under (a).

## Verify

- Render the seeded table at 1440 and 390 under the chosen setting and confirm the row pitch.
- Under (b), confirm the Inspector's own long address still wraps as it does today, in
  `app-exit-inspector-1440.png` it wraps to eight lines in the `Heading level={2}` (y=180-365) and ten lines
  in the `MetadataList` "Address" row (y=500-700), neither overflowing the panel.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

`table-filter` was never rendered, so the "roughly seven lines" figure is a source reading, not a
measurement (decision 22). The wrap variant was never rendered at any width, and its effect on the compact
branch at 390 (`:615-617`) is unknown. The truncation was measured on one seeded row only.

## Decision

Decided in the implementation pass (user delegated): Set textOverflow to wrap on the Exits Table
only, leaving the Inspector wrapping untouched. Real exit addresses are short and the long seeded
value wrapping is the template accepted behaviour and readability win.
