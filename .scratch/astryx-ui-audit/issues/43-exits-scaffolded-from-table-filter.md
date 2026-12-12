# 43: Exits is a verbatim scaffold of `table-filter`, the template the spec did not choose for it

**What to build:** Nothing is built here: Exits keeps the `table-filter` frame it was scaffolded from, and the spec's template mapping is the artefact that changed.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: high
Screen: Exits
Source finding: Exits-F1; exits.md Rendered evidence R1, R2, R3, R5
Pass: second

## Acceptance criteria

- [ ] No change is made to the Exits frame. Proven by the ticket's `Status: wontfix` and spec decision 16.
- [ ] `[data-testid="exit-count"]` and the exit rows still render as they do today. Proven by `npm run e2e:browser`.

## Problem

The screen's frame is not the `table-page` or `table-inbox` frame that spec decision 7 maps Exits to. It is
`table-filter`, block for block:

- the four `stylex.create` rules, comments included, `web/src/ExitTable.tsx:178-196` against
  `table-filter/page.tsx:1297-1311`, `:1756-1758`, `:1763-1769`, `:1779-1781`;
- `useResizable({defaultSize: 380, minSize: 320, maxSize: 560})` (`web/src/ExitTable.tsx:417-421` against
  `table-filter/page.tsx:2236-2240`);
- the row-activation plugin (`web/src/ExitTable.tsx:563-602` against `table-filter/page.tsx:2735-2775`);
- the Inspector body, down to the 104px `MetadataList` label column (`web/src/ExitTable.tsx:771-953`, `:836`
  against `table-filter/page.tsx:4160-4270`);
- the panel block and its comment (`web/src/ExitTable.tsx:957-977` against `table-filter/page.tsx:4316-4338`)
  and the `BottomSheet height="tall" padding={0}` (`web/src/ExitTable.tsx:979-989` against `:4346-4355`);
- the header wording, `LayoutHeader hasDivider label="Exit filters and table actions"`
  (`web/src/ExitTable.tsx:999`) against `label="Job filters and table actions"` (`table-filter/page.tsx:4369`)
  and `LayoutContent padding={4} label="Exits"` (`web/src/ExitTable.tsx:1046`) against `padding={4}
  label="Service jobs"` (`:4516`).

The render pass shows the visible half of the same thing. `app-exits-1440.png` draws `table-filter`'s
two-row band and toolbar, not `table-page-1440.png`'s heading + metadata grid + in-content toolbar (R1);
`app-exit-inspector-1440.png` shows `table-filter`'s single-close pane header and `end`-slot panel rather
than `table-inbox-1440.png`'s split pane (R3); `app-exits-390.png` stacks like `table-filter` (R5).

## Reference

Spec decision 16: "Slots and Exits are judged against `table-filter`, the template they were scaffolded
from. Findings that existed only because they were measured against `table-page` are closed as `wontfix`
with that reason." Spec decision 2 makes the shipped templates the yardstick, and `table-filter` is one of
them, just not one of the two the spec named.

Spec decision 22 records the caveat that `table-filter` itself was never rendered, so "matches the
template" on this screen is a source reading of `/tmp/opencode/astryx-templates/table-filter/page.tsx`, not
an observation.

## Fix

None. Closed by decision 16: `table-filter` is Exits' template, and the current frame is correct.

The source audit's path (b), rebuild to `table-page`, is explicitly rejected. It would move the screen
away from the template it was built from, and it would change three things the user sees: the masthead
stops being pinned and scrolls with the table, `dividers="rows"` (`web/src/ExitTable.tsx:1074`) becomes
`dividers="none"`, and `textOverflow="truncate"` (`:1076`) becomes `"wrap"` (R1).

Every other Exits issue in this range is judged against `table-filter`; the ones that only existed against
`table-page` or `table-inbox` are issues 44 and 52.

## Behaviour change

No.

## Verify

Nothing to verify, no change is made. If the user ever reopens the template question, render `table-filter`
first: decision 22 records that it was never rendered, so the comparison is currently source-only.

## Not verified

`table-filter` was never rendered, so its masthead, toolbar and panel are read from source. The scrolled
state was never captured, so whether the masthead is genuinely pinned was not observed. `table-page`'s
`contentWidth` cap did not reproduce in the template render app and must not be scored from those shots
(decision 22).
