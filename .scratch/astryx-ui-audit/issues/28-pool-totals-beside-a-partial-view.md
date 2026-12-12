# 28: Pool totals are shown beside a filtered or empty view without saying so

**What to build:** With a filter on, a user can tell whether the totals describe the pool or the filtered view, so the Summary line and the slot count never read as a contradiction.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Slots
Source finding: Slots-F7, R11
Pass: first

## Acceptance criteria

- [ ] With a search that matches nothing, the screen says whether the totals are pool-wide or partial, and the slot-count readout beside `[data-testid="pool-summary"]` does not contradict them. Proven by a browser render of the no-match state; no testid exists for the slot-count readout, so one would need adding.
- [ ] With no filter on, the Summary line is unchanged. Proven by `npm run e2e:browser`.

## Problem

`web/src/SlotTable.tsx:694` renders `computeTotals(snapshot)`, pool totals that
ignore `query` and `runtimeFilter`, while the only filter feedback is the "N
slots" `Text` at `web/src/SlotTable.tsx:720-723`.

Measured in `app-slots-search-no-match-1440.png`: the Summary line still reads
"Exits 23 · Unique IPs 23 · Leasable 12 · Connected slots 2 · …" while the
count beside the filter reads "0 slots" and the table is replaced by an empty
state. The figures describe the pool, not the view, and nothing says so.

## Reference

- The `table-page` template's defining behaviour: "**Derive the summary from
  the rows on screen.** `visible` feeds the body and every figure under it…
  The failure mode this avoids is a hardcoded total that quietly disagrees with
  the rows above it", and "A filter that matches *something* needs the opposite
  treatment: the rows are fine, but every figure below them now describes a
  subset, so the `Banner` says so", implemented as
  `<Banner status="warning" title="Filtered view, these totals are partial" description={…} endContent={<Button label="Clear all filters" … />} />`
  (`/tmp/opencode/astryx-templates/table-page/page.tsx:89-103`, `:991-1006`).
- Totals are computed outside the screen: `web/src/SlotsDestination.tsx:31`.

## Fix

Two options; a person must pick one before any code changes:

- **(a)** While a filter is on and rows remain, mount
  `<Banner status="warning" title="Filtered view, these totals are partial" description={`Showing ${filtered.length} of ${rows.length} slots.`} endContent={<Button label="Clear filters" variant="secondary" onClick={…} />} />`.
- **(b)** Keep pool-wide figures and state in the Summary line that they
  describe the pool rather than the view.

The decision is product-level: an operator may legitimately want pool-wide
figures beside a narrowed table.

## Behaviour change

Yes if the figures are re-derived, they would start describing the filtered
subset instead of the pool. Option (b) changes no behaviour.

## Verify

- With a search that matches nothing (`app-slots-search-no-match-1440.png`
  state), the screen either says the totals are partial or says they are
  pool-wide; the "0 slots" readout and the Summary line must not read as a
  contradiction.
- With no filter on, the Summary line is unchanged.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- Whether pool totals should follow the filter at all, the open product
  question.
- `table-page`'s Banner was not rendered in this pass; the reference is source
  only, and the accepted yardstick for this screen is `table-filter`, which has
  no summary line and no such banner (issue 25).

## Decision

Decided in the implementation pass (user delegated): Keep pool-wide totals unchanged and label them
Pool-wide totals when a filter is active, whether from query or runtime filter and regardless of
match count including no match. Leave the unfiltered summary unchanged and keep the slot count as
the view count, with no Banner.
