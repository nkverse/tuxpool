# Cockpit UI redo — shipped Astryx templates, used as shipped

Status: implemented

Related: `.scratch/cockpit/spec.md` (v1 cockpit; amended by this spec), ADR-0001 §10 (cockpit observability)

## Problem Statement

The cockpit works, but it does not look designed. The UI shell was never taken from an
Astryx template: it is a top bar and a tab strip assembled by hand, with the pool totals
drawn as seven boxed cards and every destination wrapped in a bare, rounded-to-nothing
`Section`. There is no navigation rail, so the totals and the tab strip scroll away once a
slot or exit list gets long. The one thing an operator looks at most — the per-slot action
column — stacks three buttons and up to three reason lines into a single cell, so rows are
ragged and the table fights truncation. The login screen is likewise hand-composed, not
built from a login template.

None of this is hand-written CSS: there are no raw elements, no hex values, no inline
styles and no overrides. The failure is composition — Astryx parts were used, but not an
Astryx design. The operator asked for a cockpit built from shipped templates precisely so
that the result looks human-designed rather than improvised, and the current result does
not meet that bar.

## Solution

Rebuild every cockpit surface from an Astryx template, used as scaffolded. The frame,
spacing, padding and component choices come from the template; only the content and the
data wiring are ours.

- The app is hosted in the sidebar shell template, with Slots, Exits, Commands and Config
  as four sidebar destinations carrying their own selection and counts. The live feed
  status and Log out move to the sidebar's account footer.
- Slots and Exits are real template tables with the template's filtering, sorting, column
  and density controls, and a resizable right-hand inspector opened from a row. The
  inspector carries the slot or exit detail, all of its controls with the reason each
  disabled control is disabled, and that slot's recent commands.
- The pool totals become one compact stat strip at the top of Slots: label and number,
  one line, no card boxes.
- Commands is a timeline in the template's own style, and the same timeline appears in
  miniature inside a slot's inspector.
- Config becomes the template's settings panels — Inventory and Defaults — edited in
  place, with Save and Cancel in a toolbar and a toast on save.
- Login is the shipped login card: one token field, one primary button, an inline error,
  and the expired-session notice as a banner on the card.

The theme stays the shipped `neutral` dark theme with no palette or spacing overrides.
Functionality, data flow, protocol, semantics and the browser acceptance surface are
frozen: this is a UI redo, not a behaviour change.

## User Stories

1. As an operator, I want every cockpit screen built from a shipped Astryx template, so
   that the interface looks designed by humans rather than improvised around components.
2. As an operator, I want the shell to keep the template's frame, spacing and padding, so
   that pages line up consistently as I move between destinations.
3. As an operator, I want a persistent sidebar with Slots, Exits, Commands and Config, so
   that I can reach any destination in one click.
4. As an operator, I want to see which destination I am on, so that I always know where I am.
5. As an operator, I want the slot count on the Slots destination, so that I can read pool
   size without entering the page.
6. As an operator, I want the live feed status and the last snapshot time in the sidebar
   footer, so that I can judge staleness from any destination.
7. As an operator, I want Log out in the sidebar footer, so that ending the session does
   not depend on the page I am looking at.
8. As an operator, I want the sidebar to collapse and resize as the template ships it, so
   that I can give the tables more room.
9. As an operator, I want the sidebar to fold into a drawer on a narrow screen, so that the
   cockpit still works from a laptop or phone.
10. As an operator, I want the pool totals as one compact stat strip at the top of Slots,
    so that inventory is readable in one glance without seven boxes competing for space.
11. As an operator, I want each total to show a label and a number in the same row, so that
    the strip scans like a dashboard rather than a card grid.
12. As an operator, I want an unmetered allowance shown as "unmetered", so that I never
    misread it as a number.
13. As an operator, I want totals on Slots only, so that the other destinations are not
    diluted by repeated pool-wide numbers.
14. As an operator, I want the slot table to fill its destination, so that the sidebar and
    inspector do not leave the table a narrow column.
15. As an operator, I want the slot table's filter, sort, column and density controls from
    the template, so that I can shape the view without hand-made controls.
16. As an operator, I want slot rows free of a permanent stack of buttons and reasons, so
    that row heights stay even and columns stay readable.
17. As an operator, I want a slot's actions revealed on hover and on keyboard focus, so
    that the row is quiet until I need it but never unreachable by keyboard.
18. As an operator, I want one primary action per row, with the rest behind an overflow
    menu, so that the common action is one click and the rare ones stay available.
19. As an operator, I want clicking a slot row to open an inspector, so that detail does not
    force a page change.
20. As an operator, I want the inspector to show phase, desired state, bucket, spend,
    allowance, age and last seen, so that I can judge one slot without scanning the table.
21. As an operator, I want the inspector to offer start, stop, drain and rotate, so that
    every slot command is reachable from one place.
22. As an operator, I want each disabled control in the inspector to name its reason, so
    that a dead button never looks like a bug.
23. As an operator, I want the start control to open its prefilled popover, so that the
    common case stays one click.
24. As an operator, I want stop to ask for confirmation naming the slot, so that I cannot
    kill capacity by accident.
25. As an operator, I want each command to show `delivered` and then `acked` with the
    runner's own result, so that "sent" is never confused with "done".
26. As an operator, I want a slot's recent commands inside its inspector, so that I can
    see what I just did to that slot without leaving it.
27. As an operator, I want a link from the inspector to the matching GitHub run, so that
    logs stay one click away.
28. As an operator, I want the inspector to close back to the full table, so that the row
    detail is never in the way.
29. As an operator, I want the exit table to use the template's filter bar instead of two
    hand-made selects, so that filtering feels native to the template.
30. As an operator, I want to filter exits by slot and by country, so that I can audit one
    slot's holdings or one country's supply.
31. As an operator, I want to choose exit columns and density, so that I can trade detail
    for rows when the pool is large.
32. As an operator, I want exit rows to open an inspector, so that rotate is reachable
    without a permanent action column.
33. As an operator, I want rotate to state that it spends one change and to be refused with
    a reason when allowance is gone, so that a failure is never mysterious.
34. As an operator, I want the command log as a themed timeline, so that the pool's history
    reads like an activity feed rather than a spreadsheet.
35. As an operator, I want each command entry to keep time, action, slot, issuer, status and
    result, so that I can reconstruct what I did.
36. As an operator, I want the command log ordered as it is today, so that nothing about
    reading history changes.
37. As an operator, I want Config to use the template's settings panels, so that editing
    the pool looks like editing settings, not filling a form in a box.
38. As an operator, I want Inventory and Defaults as separate sections, so that the slot
    list and the start defaults are distinct concerns.
39. As an operator, I want to add a slot from Inventory, so that pool size is not fixed.
40. As an operator, I want adding a slot to keep showing "waiting for supervisor" with a
    start-now action, so that I know why it is idle.
41. As an operator, I want to remove a slot with a confirmation, so that removal is safe.
42. As an operator, I want defaults edited in place, so that changing country, roots,
    branch, hold minutes or max cycles is direct.
43. As an operator, I want Save and Cancel in a toolbar, so that edits are deliberate and
    reversible.
44. As an operator, I want a toast confirming a saved configuration, so that a save is
    visibly acknowledged.
45. As an operator, I want validation bounds shown once per field and enforced by one source
    of truth, so that a field can never disagree with its own rule.
46. As an operator, I want invalid input reported with the tokenised field or banner styling,
    so that errors look like errors everywhere.
47. As an operator, I want invalid slot names and out-of-range defaults rejected with a
    specific message, so that a typo cannot create an unusable pool.
48. As an operator, I want the login screen built from the login template, so that the first
    screen matches the quality of the rest.
49. As an operator, I want a single token field with an inline error, so that a paste mistake
    is obvious and safe.
50. As an operator, I want an ended session to land me on the login card with an
    explanatory banner, so that I am not left staring at stale data.
51. As an operator, I want the login card to contain no social login, signup or policy
    blocks, so that the screen contains only what the pool needs.
52. As an operator, I want the stale-feed banner to remain, so that I know when what I see
    is not current.
53. As an operator, I want empty states that say what to do next, so that a blank table is
    not ambiguous.
54. As an operator, I want keyboard navigation, labelled tables and announced command
    results, so that the redo does not regress accessibility.
55. As an operator, I want no colour, font or spacing overrides, so that the cockpit keeps
    the shipped theme and stays consistent with the design system.
56. As a pool maintainer, I want the browser to keep never receiving the pool token, so that
    the redo does not weaken the session model.
57. As a pool maintainer, I want the redo to change no API, WebSocket message or command
    semantics, so that a UI rewrite cannot alter pool behaviour.
58. As a reviewer, I want the existing browser scenario extended rather than replaced, so
    that acceptance proves the new UI through the same real surface.

## Implementation Decisions

### Templates are the hard constraint

Every surface comes from a named Astryx page template, scaffolded and used as shipped. The
template's frame, region budgets, padding and gap rhythm are kept; only a template's
placeholder content region is replaced with pool content.

- App shell: the left-sidebar shell template. This is a change from v1's top-nav shell.
  The sidebar declares its sections and items with the template's sidebar item component,
  which exposes selection, per-item end content, disabled state and nesting, and it needs
  no StyleX.
- Login: the basic login template. It is the smallest of the login family and is the only
  one without social login, a divider, a signup link or a policy block. Its error banner is
  already present.
- Slots and Exits: the filterable-table template. It ships a real table with filtering,
  sorting, grouping, column and density controls, an empty state, and a resizable
  right-hand detail panel along with dialogs and toasts.
- Commands: the timeline pattern from the detail-page template, which ships a chronological
  activity timeline rather than a table.
- Config: the settings-panels template, which ships a section navigator, rows that edit in
  place and a save/cancel toolbar.

No surface is composed by hand from primitives when a template already covers it. Where a
part is missing from the chosen template, the part is taken from another shipped template
or block, never invented.

### Theme and styling

- The shipped `neutral` theme in dark mode stays as-is. No palette, font, radius or spacing
  theme change, and no root-level overrides.
- No raw elements, no inline styles, no custom stylesheet rules, no overrides of template
  or component internals. Styling is component props first, then tokens, and only where a
  chosen template itself requires it.
- The StyleX compiler stays wired, because the table template uses StyleX. Dead scaffolding
  that no chosen template imports is removed.

### Navigation

- Four destinations: Slots, Exits, Commands, Config. Navigation is in-memory selection, as
  today; no router and no history.
- The Slots item carries the slot count as its end content. Counts are the only badge-like
  content in the rail; action and status words stay text.
- The sidebar's account footer holds the feed status indicator and label, the last snapshot
  time as supporting text, and Log out. The standalone "Signed in" label is dropped.
- The sidebar keeps the template's collapsible and resizable behaviour. On screens below the
  template's default breakpoint it folds into a drawer.
- Table destinations drop the template's capped content width so the table fills its
  region. Config keeps the narrower content column the settings template uses for forms.

### Slots destination

- A single stat strip sits above the table: seven metrics — exits, unique IPs, leasable,
  connected slots, changes spent, allowance left, duplicates removed — each rendered as a
  label above a tabular number, laid out as one row of equal cells with no card container.
  A null allowance renders "unmetered".
- The table is the template's table, full-bleed, with the template's header, filter, column
  and density affordances.
- Row actions are revealed on hover and on keyboard focus, never permanent. Each row has one
  primary action appropriate to its state and an overflow menu for the remainder. Reason
  text does not live in the row.
- Activating a row opens the template's resizable right-hand inspector. The inspector shows
  slot identity and state (phase, desired state, bucket, spend, allowance, age, last seen),
  a link to the matching GitHub run, the four controls, and the slot's recent commands.
- Each control in the inspector states its own disabled reason in place.
- Closing the inspector returns the table to full width.

### Exits destination

- The template's filter bar replaces the two hand-made selectors. Slot and country remain
  the two filterable dimensions.
- Column visibility, density and sorting come from the template.
- Activating a row opens the inspector with exit detail (address, slot, city, country,
  age, leasable state) and the rotate action, including its one-change cost and its
  refusal reason when allowance is spent.

### Commands destination

- A timeline in the detail-page template's style, preserving the existing fields (time,
  action, slot, issuer, status, result) and the existing ordering.
- Status is expressed as text plus the template's status treatment, never as a bare badge
  count.

### Config destination

- Two settings panels sharing one section navigator: Inventory and Defaults.
- Inventory supports adding a slot and removing a slot with confirmation. Adding still does
  not dispatch; a newly added slot still shows "waiting for supervisor" with start now.
- Defaults edits country, roots, branch, hold minutes and max cycles in place.
- Save and Cancel live in the template's toolbar; a successful save raises the template's
  toast.
- Validation ranges have one source of truth, rendered as field descriptions and enforced
  by the same values. Both the slot-control popover and the config panel read from it.
- Field errors use the tokenised field status or banner form. No bare supporting text as an
  error message.

### Login

- The basic login template, used as shipped: logo block above a single card capped at 400
  units wide, heading and one supporting line, one password-type token field, one primary
  button.
- A rejected token renders the template's inline error banner. An ended session renders its
  notice as a banner on the card.
- No social buttons, no "or continue with" divider, no signup link, no terms block.

### Behaviour is frozen

Nothing below changes: login and logout, session expiry handling, live feed with reconnect
and stale banner, last-snapshot time, all totals and their meanings, the four destinations
and their data, start/stop/drain/rotate with delivered → acked semantics, the start
popover prefilled from defaults, config add/remove/edit semantics, supervisor-facing
config and intent, empty states, disabled-reason text, keyboard navigation, labels and
announcements, and the pool token never reaching the browser.

Test identifiers the browser acceptance surface depends on stay stable: the login field and
submit, slot and exit row identifiers, the four slot command triggers, the stop and start
confirmations, the command status and desired-state identifiers. Only the old tab
identifiers change, to destination identifiers.

### What the redo removes

- The hand-composed shell: top bar, tab strip and the four transparent sections used as
  tab panels.
- The seven-card totals grid.
- The permanent action column with stacked reasons.
- The two hand-made exit filter selectors.
- Per-column magic pixel widths, fixed overlay widths and duplicated validation strings.
- Dead scaffolding no chosen template imports.

## Testing Decisions

A good test asserts what an operator can observe through a public surface — HTTP status and
body, WebSocket messages, or what a browser can see and click. It must not assert component
names, class names or internal state.

**Seam 1 — the existing browser scenario (primary, highest).** The cockpit spec's browser
seam already drives the real worker over HTTP and WebSocket: login, slot table, exit table,
stop with `delivered` then `acked`, start with a dispatched workflow, and a clean console.
This spec extends that same scenario rather than adding a harness:

- log in and reach each of the four destinations through the sidebar;
- assert the slot and exit tables render from live data;
- open a slot inspector, issue stop, and see `delivered` then `acked` inside it;
- confirm desired state is stopped, then start and see the dispatched result;
- open Config, change a default, save, and see the save acknowledged;
- run once at desktop width and once below the template breakpoint to prove the drawer
  navigation works;
- assert no page error and no console error.

The existing runner, the real local workerd and the seeded pool are reused unchanged.

**Seam 2 — the existing pure model tests.** The validation bounds that the redo
de-duplicates are covered by the model test that already exists for that decision logic.
No new seam is added; nothing else in this redo has behaviour to test.

**Delivery gate.** The Astryx doctor must pass on the built output. Screenshots at desktop
and narrow widths are reviewed by the operator before redeploy.

## Delivery Notes (operator-approved, 2026-12-03)

The first delivery passed the assertions but not the operator's review of the rendered
design. The operator then approved these changes to the plan:

- Pool totals are one wrapping summary line in the table page header, not a seven-card
  stat strip. The templates have no stat strip, and the strip broke at phone width.
- Slot actions are inspector-only. The table has no permanent Actions column and no
  hover action buttons; a row click opens the inspector.
- The status marker in the Commands timeline sits in the template's avatar-sized column,
  with a continuous vertical rail connecting entries.
- Config saves per row (`Edit` -> inline field -> `Save`/`Cancel`) like the settings
  template; there is no page-level footer.
- The table content keeps the template's deliberate 16px gutter so the first and last
  cells are not flush to the edge.
- Spacing was taken one step roomier through the `tuxpool` theme (extends `neutral`,
  `spacious` on `table-row` and `section`) and both tables default to the template's
  `balanced` density. No per-page padding changes.

## Out of Scope

- Any API, protocol, WebSocket message, command semantic, storage or supervisor change.
- New history, charts, "distinct today" or "changes left today" over time.
- A client-side router, deep links or browser history for destinations.
- Multi-user accounts, roles or per-user audit trails.
- Mobile-first layout beyond the template's own drawer behaviour.
- A palette, font or radius change. Spacing was adjusted through the theme during
  delivery with operator approval; see Delivery Notes.
- Templates or blocks beyond those named in Implementation Decisions, unless a missing part
  cannot be sourced from them.
- CI deployment.

## Further Notes

- This spec amends the v1 cockpit's shell decision. That spec locked the top-nav shell and
  said the decision reopens with the operator rather than being edited silently; this is
  that reopening, and the new pick is the left-sidebar shell.
- The template choice is hard to reverse, surprising without context, and the product of a
  real trade-off, so it is a candidate ADR alongside ADR-0001.
- The filterable-table template is the Astryx build kit's own recommendation for this
  product; v1's shell was chosen before that recommendation was weighed.
- Dense data stays rows, not cards. The pool totals are a single summary line in the
  table header, not tiles; see Delivery Notes.
- The repo has no glossary yet. If one is added, the terms to settle first are destination,
  inspector, stat strip and command log.
