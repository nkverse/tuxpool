# Astryx UI audit

Status: needs-triage

Feature slug: `astryx-ui-audit`
Branch: `ticket/astryx-ui-audit` (worktree `.worktrees/astryx-ui-audit`)
Revision under audit: `a55bc95e94ccb076f58b82237299b116af54fec3`
Astryx: 0.7.17, pinned exactly in `web/package.json`
Report: `audit.md` in this directory

## Problem statement

The Cockpit UI was built by a junior dev on Astryx. The Astryx templates look well done; this
implementation "isn't perfect". The whole UI needed review against the templates it was built
from and against Astryx's own usage guidance, so the worst problems could be fixed from
evidence rather than taste.

The audit verdict is that the Cockpit was built from the templates, not from scratch: the shell
measures identically to its template, Slots and Exits are scaffolds of their table template, and
Config follows its settings template, including the parts that look unusual. "Isn't perfect" is
therefore a set of precise departures from those templates, plus five real bugs the audit turned
up (the Exits probe sort, the Exits column picker, and three Config state bugs). None of the
resulting tickets is a blocker.

## Solution

Audit every screen against the rubric in `rubric.md` (transcribed from the Astryx
code-quality guidance) and against the template it was built from, with source evidence and
rendered evidence. Findings become one ticket per problem. The narrative report records what
matches the templates, what departs from them, and what is broken. Fixes land in two passes,
each screen as its own commit, starting with the shell, Slots and Login, then Exits, Config and
Commands.

## User stories

1. As a maintainer, I want one report that says what matches the templates, what departs from them, and what is broken, so that I can open the evidence behind each claim.
2. As a maintainer, I want one ticket per problem, each with a user-visible outcome and an observable acceptance criterion, so that I can hand the junior dev a precise fix list.
3. As a Cockpit user, I want the screens I look at most (shell, Slots and Login) to stop showing the defects this audit found, so that my most-used screens are correct.
4. As a Cockpit user, I want one full-width stale-feed notice above the rail on every Destination and while waiting for the first snapshot, so that Config and the pre-first-snapshot state show the notice too.
5. As a user waiting for the first snapshot, I want the waiting text inset like every other Destination, so that it does not sit flush against the rail and the viewport edge.
6. As a Cockpit user, I want one loading affordance in the same place for the session check and the first snapshot, announced once to a screen reader, so that both waiting states read the same way.
7. As a Cockpit user, I want the live-feed status row on the rail's item axis in both rail states, so that the last-snapshot time is shown in exactly one place.
8. As a user on the signed-out screen, I want the login card on the page ground, carried only by its outline, so that the screen matches the login template instead of inverting it.
9. As a phone user, I want the authenticated shell's top bar to extend under the status bar and out to the screen sides with its items inside the safe area, so that the shell uses the full phone screen.
10. As a Cockpit user, I want the browser tab to show the app's mark with no favicon 404 on a cold load, so that the tab identifies the app.
11. As a Cockpit operator, I want to deep-link to a Destination, reload without losing it, and move between Destinations with Back and Forward, so that a Destination survives reload and navigation.
12. As a Cockpit user, I want the rail to group its Destinations with a divider and headings as its template does, or the flat list recorded as a deliberate convention, so that I can tell whether the flat rail is intentional.
13. As a Cockpit operator, I want the last-snapshot time stated once with no contradicting wording between the rail and the stale notice, so that I read one live-feed fact in one place.
14. As a maintainer, I want relative imports across the frontend source written one consistent way, so that the shell's import block reads consistently.
15. As a maintainer, I want the app to mount without a redundant type assertion, so that a future change making the mount point nullable again fails the build instead of being hidden.
16. As a user on the signed-out screen, I want one page frame with one main landmark and a single content gutter, so that the login card measures the template's width at phone width.
17. As a user who submits an empty token, I want the validation message attached to the token field and clearing as soon as the field has content, so that I can see and fix the field that failed.
18. As a user signing in, I want the login form's fields laid out by the documented form owner with today's spacing unchanged, so that the form follows the documented pattern without a visual change.
19. As a returning user, I want my browser or password manager to fill and save the pool token, so that I do not retype it on return visits.
20. As a user whose session ended, I want an informational notice I can dismiss, distinct from the bad-token error, so that I can tell session expiry from a rejected token.
21. As a user on the single-field login form, I want the field labelled "Pool token" with no "Required" marker, so that the requirement is still communicated on an empty submit without a redundant marker.
22. As a Cockpit user, I want to see which slot row is open in the Inspector and a pointer cursor on every row, so that the selected row is visible and rows signal they are clickable.
23. As a Cockpit user, I want the Inspector to stay docked whether or not a slot is selected, so that the table keeps one width and the content region stops resizing on every open.
24. As a Cockpit user, I want the Summary line at the table's body size wrapping between whole metrics at phone width, so that no wrapped row starts with a separator.
25. As a user with a filter on, I want to tell whether the pool totals describe the pool or the filtered view, so that the Summary line and the slot count never read as a contradiction.
26. As a screen-reader user, I want a refusal or timeout that never produced a command record announced once, so that I hear it once and never hear a snapshot-backed refusal twice.
27. As a Cockpit user, I want to start a slot by pressing Enter in any Start field and to get a bottom sheet on a phone, so that I can start a slot from the keyboard and on a phone.
28. As a user whose search matches nothing, I want the empty state to show an icon with "Clear filters" as the primary action, so that my next step is obvious and still clears both filters.
29. As a user with a filter on, I want one row-level "Clear all" beside the slot count, so that I can reset the search and the runtime filter together.
30. As a user whose start is refused, I want the refusal readable without the popover covering or clipping the Inspector's panel title, so that I can read why the start was refused.
31. As a maintainer, I want the slot table's rows addressable by test id and admitting windowing with no visible change, so that the table stays testable and can be windowed.
32. As a Cockpit user, I want the Inspector to open at the documented width, the same as the Exits Inspector, so that its content has the room the documented range expects.
33. As a screen-reader user, I want the Slots content region named "Slots", so that I hear the same name Exits already gives its own region.
34. As a Cockpit user with Stop disabled, I want Stop's reason shown once while its confirmation still confirms destructively, so that I do not read the reason twice.
35. As a maintainer, I want the comment explaining the table's gutter to name the mechanism that produces it and the View options trigger to keep the template's chevron, so that the comment does not misattribute the template.
36. As a Cockpit user, I want a leading search icon in the slot search field at every width, so that I recognise the field as search with its value, clear control and hidden label unchanged.
37. As a Cockpit operator, I want clicking the Probe column header to sort Exits by last probed country with unprobed rows grouped together, so that the sort control does something.
38. As a user of Exits, I want the column picker to be unable to hide the Exit column or empty the table and to offer a reset to the default set, so that I cannot empty the table by accident.
39. As a Cockpit operator with the Inspector open, I want the default Exits columns I need reachable and the comment about them fitting to match the screen, so that no needed column is sliced or off-screen.
40. As a Cockpit operator rotating an exit, I want the confirmation to mark the choice destructive, resist backdrop dismissal, and leave a refused rotate visible after it closes, so that rotation is confirmed safely.
41. As a user of Exits, I want to narrow the inventory by typing free text, so that I am not limited to the two selectors.
42. As a user of Exits, I want a set filter to look different from an unset one and to be clearable from its own trigger in one click, so that I can see and clear the filter.
43. As a maintainer, I want the Exits page to stop repainting a surface the shell already owns with no visual change, so that the surface has one owner.
44. As a maintainer, I want the open Exits row to keep its pressed-overlay tint through the supported property only with no visual change, so that it no longer writes a private variable nothing reads.
45. As a screen-reader user, I want to jump to the Exits Inspector as a landmark named "Exit details", so that I can navigate straight to it.
46. As a Cockpit user looking at an empty Exits table, I want the empty state shown in its usual slot with no table header above it, so that the empty state does not sit under a painted header.
47. As a Cockpit user, I want both Exits empty states to show an icon above their title, so that they match the template's no-match state.
48. As a Cockpit user, I want the Inspector's only action and the no-match state's only action to read as primary actions, so that each screen's main action is prominent.
49. As a Cockpit user, I want the Exits Inspector's status row to lead with a badge carrying the exit's state, so that the state reads as the template's panel header does.
50. As a Cockpit user, I want the Exits "View options" trigger to end in the template's chevron, so that the trigger matches the template and the unused chevron import is gone.
51. As a maintainer, I want the column picker labels derived from the column definitions instead of a second hand-written list, so that the same ten labels cannot drift apart.
52. As a Cockpit user, I want a long exit address readable in the table instead of cut mid-string, so that I can read the full address with the Inspector's wrapping unchanged.
53. As a Cockpit operator, I want each command log entry as one row carrying its dot, time, issuer, status and result, so that more entries fit the screen and I can scan history faster.
54. As a phone user, I want the compact command entry rendered at phone width, so that the full entry no longer renders at a width it does not fit.
55. As a Cockpit operator, I want each command row to show when it was issued, including the date, so that a log spanning days can be read in order.
56. As a Cockpit user, I want the empty command log at the default empty-state size like the sibling Destinations, so that its type and measure are not shrunk by the compact variant.
57. As a Cockpit operator looking at an empty command log, I want a control that takes me to Slots, so that the next step the description offers actually exists.
58. As a Cockpit user, I want the empty command log's description to wrap without orphaning a single word on its last line, so that the text reads cleanly.
59. As a Cockpit user, I want the Commands masthead to either scroll away with the log or have its pin documented as a deliberate convention, so that I can tell whether the pinned masthead is intentional.
60. As a Cockpit user, I want the command count to read as a labelled fact under the title, or the inline convention documented, so that the count is structured or knowingly inline.
61. As a Cockpit user on a wide window, I want the command log capped and centred instead of stretching the full viewport, so that entries keep a readable width.
62. As a screen-reader user, I want the Commands content region named "Commands" instead of "Content", so that I hear the Destination I am in.
63. As a Cockpit user, I want each command's status carried by more than colour and "delivered" to no longer read as blank, so that status survives colour-blindness and near-white rendering.
64. As a maintainer, I want the Commands Destination to be either the component the shell imports directly or a wrapper with a documented reason to exist, so that no pass-through wrapper hides its purpose.
65. As a Config operator, I want typing into a Defaults row to survive an accepted add or remove of a slot, so that the next snapshot does not wipe typed defaults and a write carries stored defaults rather than the unsaved draft.
66. As a Config operator, I want saving a Defaults row to validate and write only that row, so that a refusal can only name the row I have open.
67. As a Config operator, I want a refusal to stay in the panel that produced it, so that switching sections never shows another panel's error.
68. As a Config operator, I want a refused slot name reported on the field that caused it with the list header unmoved, so that I can find and fix the field.
69. As a Config operator, I want an out-of-range value in a Defaults bounds field reported at the field, so that I hear about it without waiting for Save.
70. As a screen-reader user, I want each Config outcome announced once and a remove-slot refusal spoken from inside the open dialog, so that announcements match the visible outcome and its place.
71. As a Config user, I want the save toast to be closable by hand while still reporting the save, so that I can dismiss it when I have read it.
72. As a Config user, I want Config and the table Destinations to agree on what "narrow" means, so that the nav and detail switch and the shell rail change together.
73. As a screen-reader user, I want a save timeout announced in the same words the banner shows, so that what I hear matches what is rendered.
74. As a screen-reader user, I want to jump to Config's section list as a navigation landmark named "Configuration sections", so that I can navigate straight to it.
75. As a Cockpit user, I want the Config nav heading aligned with the list icons as the settings template's nav panel does, so that the heading is not offset from the list it labels.
76. As a Config operator, I want adding a slot refused before the round trip when the defaults draft is out of range, with the refusal naming that field, so that an invalid draft does not ride along with the add.
77. As a maintainer, I want the remove-slot dialog declared where a reader can see it is mounted alongside both layouts, so that its placement is not hidden after the returns.
78. As a Config user in a right-to-left locale, I want directional icons to mirror as the settings template's do, so that direction reads correctly.
79. As a maintainer, I want Config to import its heading component from the same module its sibling Destinations use with headings unchanged, so that imports are consistent with no visual change.
80. As a Cockpit user, I want the Config nav column to size to its longest label instead of being pinned to a fixed width, so that the column fits its content.
81. As a Cockpit user, I want Inventory rows aligned with the panel heading, description, "Current slots" header and Defaults rows, so that no row jogs sideways from its neighbours.
82. As a Cockpit user, I want the Inventory row's Remove label flush with the row's right edge as Edit is in the Defaults panel, so that both panels end their labels at the same edge.
83. As a Cockpit user, I want the Inventory list to close with a divider under its last row as the Defaults panel's rows do, so that the list reads as a finished block.
84. As a Cockpit user, I want Inventory rows at the same density as the Defaults rows, or the compact density documented as content-driven, so that row density is consistent or knowingly different.
85. As a Cockpit user, I want the Inventory group label to read as a heading with a rule under it as the settings template's group headings do, so that the group hierarchy is clear.
86. As a Config operator, I want the add-slot field to span the content column as every field in the template's settings rows does, so that the field spans the row like its siblings.

## Implementation decisions

- **D1. Complaint:** everything, weighted towards look and usage.
- **D2. Yardstick:** the Astryx templates as shipped. The app should look as if it were scaffolded from them with only the content replaced.
- **D3. Fix latitude:** restructuring screens to match template frames is allowed, but the audit comes first and fixes are reviewed screen by screen.
- **D4. Deliverable:** audit plus fixes for a prioritised subset, with the audit written so the junior dev could act on it.
- **D5. Evidence:** code reading, plus a real browser render of each screen compared against the matching template, plus the built-output doctor check passing.
- **D6. Location:** this worktree, never the main checkout.
- **D7. Template mapping** (accepted, then corrected by D16):
  - Cockpit shell: `shell-side-nav` (AppShell with SideNav)
  - Login: `login-card`
  - Slots: `table-filter`
  - Exits: `table-filter`
  - Commands: no timeline template exists, so the header and empty state are judged against `table-page` and entries are judged on their own
  - Config: `settings-sidebar` (Settings Panels)
- **D8. Intentional conventions:** only dark-only mode, owned by the app entry module and the document head, is treated as intentional. Every other suspect is an open finding. Two suspects claimed a template as their source and were checked against the shipped template: the card per command in the Command log is unsupported by any pinned-version template, and Config's narrow nav and detail switch is template-faithful.
- **D9. Theme is out of scope:** the local `tuxpool` theme (extends `neutral`, spacing only) stays as it is. Do not propose palette, font or density changes.
- **D10. Version:** audit against the installed 0.7.17, using the project's own CLI. Newer Astryx docs describe 0.7.20 and later and must not be used as evidence.
- **D11. Rendered evidence:** rendered evidence comes from the repo's browser scenario harness and its fixtures, plus any empty, loading and error states that harness can reach. Not a live pool.
- **D12. Fix passes:** first fix pass is the Cockpit shell, Slots and Login. Second pass is Exits, Config and Commands.
- **D13. Interaction changes** are allowed where Astryx's documented pattern requires it, each flagged with before and after behaviour.
- **D14. Output:** the narrative report plus one ticket per problem.
- **D15. Commits:** one commit per screen on this branch, nothing pushed.
- **D16. Re-mapped yardstick:** Slots and Exits are judged against `table-filter`, the template they were scaffolded from. Findings that existed only because they were measured against `table-page` are closed as `wontfix` with that reason, notably the pinned masthead.
- **D17. Row activation follows the template:** whole-row activation stays. Slots must regain the template's `xstyle` behaviour: pointer cursor on every row and active highlight on the selected row. The `Table` component docs say the opposite; the template wins. The `stylex.create` this needs stays, so the built-output purity warning from the doctor check on the built app is accepted and documented. It does not appear in either CI gate (the source doctor gate or the built doctor gate).
- **D18. Stale-feed banner:** the stale-feed banner moves into the AppShell banner slot so every Destination shows it, including Config and the pre-first-snapshot state. This is a behaviour change.
- **D19. Functional bugs:** the Exits probe sort no-op, the Exits column picker that can empty the table, and the three Config state bugs are fixed in the second pass, each as its own commit.
- **D20. Command log entries** are rebuilt as rows (`List` with `ListItem` and `Timestamp`, the `incident-console` pattern), replacing the card marker and the divider rail.
- **D21. Signed-out shell ground:** the signed-out shell switches its AppShell `variant="surface"` to `variant="wash"`. Measurement settled the conflict: the visible ground is painted by the AppShell content region (the `main` landmark), not by the shell root, so `variant="surface"` is a no-op for the ground and the source reading was right about the root while the render was right about what the user sees. `wash` paints both root and content with the body background token, which measures as the same dark ground under the equally dark login card with its outline, matching `login-card` exactly. `section` and the bare default were measured and do not fix it. The shell owns this line; Login's copy of the ticket is `wontfix` naming it.
- **D22. Render evidence caveats:** `table-filter` was rendered late, so some "matches the template" claims on Slots and Exits were source readings at the time of writing; `table-page`'s content-width cap did not reproduce in the template app and must not be scored from those shots.

## Testing decisions

- Rendered evidence comes from the browser scenario run and the scratch renders captured during the audit, never from a live pool.
- A ticket that changes the web workspace is proven by the built-output doctor check, and by the lint and test checks where it touches code they cover.
- Acceptance criteria are observable through a public surface, and a criterion about a browser control names that control's existing `data-testid`, per the spec contracts. The browser scenario is the existing seam; this work extends its reach to empty, loading and error states rather than adding a new seam.

## Out of scope

- Theme design: palette, fonts, density.
- The worker and Durable Object backend, except where it changes what a screen renders.
- Astryx version upgrades.
- Non-UI modules, except where they change what a screen renders.

## Further notes

### Vocabulary

Use the repo's terms from `GLOSSARY.md`: **Cockpit**, **Destination** (one top-level screen:
Slots, Exits, Commands or Config), **Inspector** (the side panel that opens on row select),
**Command log**, **Summary line**, **Live feed**, **Snapshot**, **Session**. Do not introduce
synonyms.

### Project CLI

From the worktree root:

```
npm --prefix web run astryx -- <command>
```

Examples: `component --list`, `component <Name> --dense`, `docs is-my-code-good --full`,
`docs spacing --full`, `docs layout`, `template <id> --skeleton`, `template <block>`,
`search "<words>"`, `doctor`, `doctor --built .`.

If a doc or command is missing in 0.7.17, record that as an evidence gap and fall back to
`rubric.md`.

### Constraints for every agent

- Read-only on the app, except for the ticket or findings file the agent owns.
- No builds, dev servers or browser-scenario runs during a source pass; the render pass is run
  separately.
- Cite `file:line` for every source claim. Name the rendered state for every visual claim.
- Never turn missing evidence into a pass: mark it `not inspected`.
- Do not flag dark-only mode. Do not propose theme changes.

### Tickets

Tickets follow `docs/agents/spec-contracts.md`: a `# <NN>: <title>` heading, `What to build`,
`Blocked by`, `Status`, and at least one acceptance checkbox, numbered contiguously from `01` in
dependency order. Each ticket may add the audit's own sections: Problem, Reference, Fix,
Behaviour change, Verify, Not verified. One ticket per problem, not per finding ID: when a source
finding and a render observation describe the same problem, write one ticket citing both. A
finding closed by a decision above is still written, as `Status: wontfix` with the reason, so the
trail survives.

Cross-screen duplicates have one owner: the duplicate `main` landmark belongs to Login, the
stale-feed banner and anything the Slots audit marked "owned by shell audit" belong to the shell,
and the app-wide `useAnnounce` duplication belongs to Config. The other screen writes its copy as
`wontfix` naming the owner.

## Decisions resolved during implementation

Decided in the implementation pass (user delegated): 36 ready-for-agent, 7 wontfix (tickets 11, 26, 56, 69, 70, 95, 97), 43 decisions in total.

1. Ticket 04 ready-for-agent: both loading states become a centred Spinner with a once-only polite announcement, no Skeleton or EmptyState.
2. Ticket 05 ready-for-agent: rail footer status becomes one SideNavItem with StatusDot endContent, timestamp kept only as expanded text or in the aria-label.
3. Ticket 08 ready-for-agent: add viewport-fit=cover after ticket 04, no other padding change, verified on a notched viewport.
4. Ticket 09 ready-for-agent: add an SVG favicon from the ServerStackIcon mark linked in index.html, no ico copy.
5. Ticket 10 ready-for-agent: hash-address destinations with no router library, href plus goToView keeping view state synced.
6. Ticket 11 wontfix: wontfix, accept the flat rail list because Cockpit has no second group to divide from.
7. Ticket 12 ready-for-agent: rail footer owns the timestamp once and the stale banner drops the time.
8. Ticket 13 ready-for-agent: normalise relative imports to explicit extensions by codemod, verified by lint and tsc.
9. Ticket 19 ready-for-agent: token field gains a name and current-password autocomplete so managers can fill and save it.
10. Ticket 20 ready-for-agent: session-ended banner becomes dismissable info distinct from the bad-token error.
11. Ticket 21 ready-for-agent: drop isRequired from the token field, empty submit carries the requirement.
12. Ticket 26 wontfix: wontfix, accept Inspector unmount because the table-filter scaffold does the same.
13. Ticket 27 ready-for-agent: summary line drops supporting size and separators, metrics wrap as whole units.
14. Ticket 28 ready-for-agent: label pool-wide totals when a filter is active, unfiltered summary unchanged.
15. Ticket 30 ready-for-agent: Start fields submit on Enter and the popover uses adaptive presentation.
16. Ticket 34 ready-for-agent: refused-start Banner moves out of the popover with popover height unchanged.
17. Ticket 38 ready-for-agent: keep Stop trigger secondary, delete duplicated tooltip reason, confirm stays destructive.
18. Ticket 47 ready-for-agent: default Exits columns refitted to fit beside the Inspector at 1280 and 1440.
19. Ticket 49 ready-for-agent: rotate confirmation becomes a destructive AlertDialog with refusal shown in the header line.
20. Ticket 50 ready-for-agent: add free-text Exits search matching address, slot, cities, countries and lease label.
21. Ticket 54 ready-for-agent: delete the private overlay variable write only, no visual change.
22. Ticket 56 wontfix: wontfix, accept empty states beside the table as both templates render them.
23. Ticket 57 ready-for-agent: empty states gain SearchIcon for no match and ServerStackIcon for no exits yet.
24. Ticket 58 ready-for-agent: sole Rotate and Clear filters actions become primary variant.
25. Ticket 59 ready-for-agent: Inspector status row leads with a Verified or Unverified Badge.
26. Ticket 60 ready-for-agent: View options trigger regains the template chevron.
27. Ticket 62 ready-for-agent: Exits cells wrap instead of truncating.
28. Ticket 64 ready-for-agent: wire compact CommandLog entry after ticket 63 keeping issuer and status visible.
29. Ticket 67 ready-for-agent: empty Commands state gains an Open Slots secondary action to Slots.
30. Ticket 68 ready-for-agent: shorten empty-state description to one sentence, next step carried by ticket 67 button.
31. Ticket 69 wontfix: wontfix, accept pinned Commands masthead as the app-wide convention.
32. Ticket 70 wontfix: wontfix, accept inline count as the app-wide shape.
33. Ticket 71 ready-for-agent: cap CommandLog content width at 960 after ticket 63.
34. Ticket 73 ready-for-agent: delivered dot becomes neutral and queued and delivered pulse, word carries status.
35. Ticket 74 ready-for-agent: keep CommandsDestination wrapper as the documented destination convention.
36. Ticket 80 ready-for-agent: Defaults NumberInputs clamp to shared field bounds.
37. Ticket 81 ready-for-agent: announce assertive outcomes once from handlers, never role alert on Banner, remove refusal closes then announces.
38. Ticket 83 ready-for-agent: name the three narrow-query contracts in table-view with no numbers changed.
39. Ticket 91 ready-for-agent: Config directional icons mirror under RTL only.
40. Ticket 95 wontfix: wontfix, accept Remove Button padding, Link would lose disabled and loading states.
41. Ticket 97 wontfix: wontfix, accept compact inventory rows as content-driven.
42. Ticket 98 ready-for-agent: inventory group label becomes Heading plus Divider landing with ticket 96.
43. Ticket 99 ready-for-agent: add-slot field fills the content column via fill StackItem.
