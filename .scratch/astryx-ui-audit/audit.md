# Astryx UI audit: report

Feature: `astryx-ui-audit`
Revision audited: `a55bc95e94ccb076f58b82237299b116af54fec3`
Astryx: 0.7.17, pinned in `web/package.json`, measured with the project's own CLI
Evidence: source reading of every screen, 50 browser renders of the app and 21 of the templates
(`/tmp/opencode/astryx-ui-audit/manifest.md`), and the rubric in `rubric.md`
Tickets: 99, in `issues/`, numbered in dependency order

## Verdict

The Cockpit was built from Astryx templates, not from scratch. The shell measures identically to
`shell-side-nav`; Slots and Exits are scaffolds of `table-filter`; Config follows
`settings-sidebar`, including the parts that look unusual. There is no raw `<div>`, `<span>` or
`<button>` in the app, no `className`, no inline style and no hardcoded colour, and
`astryx doctor` passes 23 of 23 checks on source.

So "isn't perfect" is not a design failure. It is a set of precise departures from the templates
the screens were built from, plus five real bugs the audit turned up. Of 99 tickets, 20 are high,
27 medium and 52 low; none is a blocker. 40 are ready for an agent to pick up, 28 need a decision
from you, 11 need a person to implement, 4 need triage, and 16 are closed with the reason
recorded.

## What matches the templates

These were measured, so they should not be re-litigated:

- **Shell frame**: rail 300px, both surface colours, logo, icon and label columns, 34px item
  pitch, the 283x32 selected pill and the 390 top bar all match `shell-side-nav` exactly.
- **Slots and Exits**: `table-filter` pins its masthead (113px, table scrolls beneath), paints a
  1px divider on every cell, and fills the active row `rgb(60,60,60)` against `rgb(38,38,38)`.
  Exits matches all three. The pinned masthead, which first looked like the largest deviation,
  is the template's own shape.
- **Config**: `settings-sidebar` hand-rolls the same narrow nav and detail switch, ships the same
  `Link href="#"` for Edit, and uses the same `contentWidth={1200}`. The frame is faithful.
- **Row activation**: the `Table` component docs say a row has no click prop, and the shipped
  template does it anyway. The audit follows the template, as decided.

## The departures worth acting on

First pass (shell, Login, Slots; tickets 01 to 42):

| Ticket | What the user sees | Severity |
|---|---|---|
| 22 | The selected slot row is invisible: every row is the same grey, and nothing signals a row is clickable | high |
| 01 | The stale-feed notice lives inside three Destinations, so Config and the pre-first-snapshot state never show it | high |
| 02 | The waiting-for-first-snapshot text sits flush against the rail and the viewport edge, because a `Section padding={0}` cancels the container's padding | high |
| 15 | The signed-out screen nests a second `main` landmark and doubles the content gutter | high |
| 17 | The token field's error is owned by a card banner and never clears while typing | high |
| 06 | The login card sits on a lighter ground than itself, inverting `login-card`. Fixed by `variant="wash"`, measured to match | medium |
| 31 | The no-match empty state has no icon and demotes its only action; the template has an icon and two actions | medium |

Second pass (Exits, Commands, Config; tickets 43 to 99):

| Ticket | What the user sees | Severity |
|---|---|---|
| 47 | With the Inspector open at 1440 only 6 of 9 columns fit: Verified is sliced mid-glyph, Status and Slot are off-screen, and the code comment says otherwise | high |
| 63 | Command log entries are muted cards on a hand-built rail: eight entries fill the frame where a row layout shows sixteen | high |
| 64 | The compact command entry is never selected, so the full entry renders at phone width | high |
| 79 | A slot-name refusal lands on a full-width banner below the row while the field that caused it shows no error state | medium |

## Bugs that are not visual

- **45**: the Exits Probe sort control does nothing.
- **46**: the Exits column picker is hand-rolled and can empty the table.
- **76**: an accepted add or remove slot clears the unsaved-typing guard, so the next snapshot
  wipes typed defaults.
- **77**: a Config row's Save writes the whole draft, so it can refuse on a collapsed row that
  shows no error.
- **78**: one error state serves both Config panels, so a slot-name refusal reappears as the
  Defaults banner.

## Decisions that need you

32 tickets are `needs-info` or `needs-triage`. These are the ones that change what gets built:

- **04**: should the loading states use a `Spinner` or a `Skeleton`, and what should be announced?
- **05**: the rail footer rebuilds the live-feed status row by hand. What should own it?
- **19**: the token field blocks autofill and carries no `name`. Is that deliberate?
- **28**: pool totals are shown beside a filtered or empty view without saying so.
- **34**: a refused Start popover clips the Inspector's panel title.
- **47**: nine default columns beside an Inspector. Fewer columns, a wider table region, or
  horizontal scroll by design?
- **50**: Exits has no free-text search; 23 rows can only be narrowed by two selectors.
- **64**: must the issuer label survive at phone width?
- **81**: the app announces outcomes a visible banner already carries. Astryx's own docs
  contradict each other here.
- **83**: two hand-written definitions of "narrow" while the theme owns the breakpoint scale.
- **10**: Destinations are not URL-addressable. That is a product decision, outside this audit.

## Evidence, and its limits

- `table-filter` was rendered after the first comparison pass, so a few "matches the template"
  claims in the findings files were source readings at the time they were written. The
  measurements above come from the render.
- The template app has no `AppShell`, so page-surface and content-width comparisons against it
  are artefacts and are not scored.
- The app's `tuxpool` theme matches `neutral` on every colour token but overrides spacing on
  `section` and `table-row`. Density differences there are out of scope by decision.
- Not captured: an empty Slots table (needs a 30-minute TTL), the submitting state, several
  states at 390, and the Exits rotate confirmation with its error.
- Not inspected: the accessibility tree, locales and RTL, light mode (dark-only is intentional),
  and any width other than 1440 and 390.
- The audit ran no product build, type check or test suite. One auditor ran `npm run lint` (exit
  0) and `astryx doctor`; `doctor --built .` reports one warning, which is the template's own
  `stylex.create` in Exits, and `doctor --built dist` reports none.

## Where everything is

- `spec.md`: the decisions this audit was run under, including the corrections the evidence forced.
- `rubric.md`: the yardstick, transcribed from `astryx docs is-my-code-good`.
- `findings/<screen>.md`: per-screen source findings and rendered evidence, with `file:line` and
  screenshot names.
- `issues/<NN>-<slug>.md`: one ticket per problem, in the tracker's contract.
  `npm run check:issues` exits 0.

## What I recommend next

Fix the first pass (tickets 01 to 42), starting with the 16 that are `ready-for-agent`: 01, 02,
06, 14, 15, 17, 18, 22, 29, 31, 32, 35, 36, 37, 40 and 41. One commit per screen, each proven by
a render at both widths and by `astryx doctor --built dist`. Then the second pass, where the five
bugs above are worth doing before the polish.
