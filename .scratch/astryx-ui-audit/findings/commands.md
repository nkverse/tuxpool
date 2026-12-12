# Commands, source audit

- Revision: a55bc95e94ccb076f58b82237299b116af54fec3
- Template: header and empty state against `table-page`; entries judged on their own
- Files in scope: `web/src/CommandLog.tsx`, `web/src/CommandTimeline.tsx`, `web/src/CommandsDestination.tsx`, `web/src/command-log-model.ts` (siblings read: `web/src/SlotTable.tsx`, `web/src/ExitTable.tsx`, `web/src/table-view.ts`, `web/src/CockpitShell.tsx`)
- Astryx: 0.7.17 (project CLI)

## Rubric

| Category | Result | Evidence | Fix |
|---|---|---|---|
| App fit and task completion | needs work | `web/src/CommandLog.tsx:43-58` puts the masthead in the pinned `Layout` header slot, as `web/src/SlotTable.tsx:683-743` and `web/src/ExitTable.tsx:999-1037` do, while `table-page` keeps it in the scrolling content; `web/src/CommandLog.tsx:62-67` uses `EmptyState isCompact` where both siblings use the default; `web/src/CommandTimeline.tsx:70-75,129-188` has no breakpoint although `web/src/table-view.ts:8` defines one both siblings use; `web/src/command-log-model.ts:77-84` renders time-of-day only, so with `MAX_COMMANDS = 50` (`src/edge/pool-object.ts:192`) a log spanning days cannot be ordered by what is on screen. **Rendered:** `app-commands-390.png` shows the full entry at phone width (40px marker, card, meta row below it), identical to `app-commands-1440.png`, so nothing selects the compact variant (F2 confirmed); `app-commands-1440.png` and `app-commands-390.png` show `HH:MM:SS` and no date (F3 confirmed); `app-commands-empty-1440.png` shows the compact empty state's smaller type against `app-exits-empty-1440.png` (F4 confirmed) | See Commands-F2, F3, F4, F5 |
| Astryx components | needs work | `web/src/CommandTimeline.tsx:143` wraps every command in `Card variant="muted" padding={3}` and `:46` adds a second `Card` as the marker, where `List`/`ListItem` (or `Table`) owns a chronological record; the entries render as `VStack`/`HStack` with no list semantics (`:77-190`); `Timestamp` is not used anywhere in the four files (`web/src/command-log-model.ts:77-84` formats by hand). **Rendered:** `app-commands-1440.png` shows the two-muted-card composition (a 40×40 marker card plus a 1055px entry card per row, same `#1B1B1B` fill on a `#262626` surface) joined by a 1px rail; `app-commands-390.png` shows the same at phone width | See Commands-F1, F3 |
| Icons | good | No icon import and no raw SVG in the four files: `web/src/CommandTimeline.tsx:1-8`, `web/src/CommandLog.tsx:1-17`, `web/src/CommandsDestination.tsx:1-6`, `web/src/command-log-model.ts:10`; no `@heroicons/react` component is rendered outside an Astryx icon surface. **Rendered:** no glyph appears anywhere in the Commands body in `app-commands-1440.png` or `app-commands-390.png`; the status mark is a bare 8px dot and the empty state in `app-commands-empty-1440.png` has no `icon` | None |
| Styling | good | No `stylex.create`, no `className`, no inline `style`, no hex and no px literal in the four files; all spacing and colour go through props and tokens, `web/src/CommandTimeline.tsx:45-58` (`gap`, `padding`, `width`), `:93` (`paddingBlock={1.5}`), `:142-143`, `web/src/CommandLog.tsx:45-52`. The only numbers are the two structural marker widths, `web/src/CommandTimeline.tsx:43` | None |
| Layout | needs work | `web/src/CommandTimeline.tsx:45-60` rebuilds a timeline rail out of `VStack`/`Card`/`Center`/`StackItem`/`Divider` where `List` + `ListItem` owns the job; `web/src/CommandLog.tsx:40-43` sets no `contentWidth` although the log is a list, not a full-bleed table; `web/src/CommandLog.tsx:60` gives `LayoutContent` no `label` while `web/src/ExitTable.tsx:1046` does. **Rendered:** `app-commands-1440.png` shows each entry card spanning x 368→1423 (1055px) with at most 296px of text inside it; `app-commands-1440.png` also shows the 112px entry pitch that leaves 7 complete rows plus a sliver of the 8th in a 900px viewport, where `table-page-1440.png` shows 16 rows at a 35px pitch (F1, F6) | See Commands-F1, F6, F7 |
| Images and assets | good | The surface carries no image, font or media asset: no `<img>`, `<svg>`, `url()` or font reference in `web/src/CommandLog.tsx`, `web/src/CommandTimeline.tsx`, `web/src/CommandsDestination.tsx`, `web/src/command-log-model.ts`; the only asset is the Astryx stylesheet, imported at `web/src/globals.css:1-2` | None (the product build was not run, see Not inspected) |
| Code health | needs work | `web/src/CommandsDestination.tsx:14-19` is a pass-through that forwards two props unchanged to `CommandLog` from its only caller, `web/src/CockpitShell.tsx:310`; `web/src/CommandTimeline.tsx:80-188` duplicates the whole entry in two near-identical branches; `web/src/CommandsDestination.tsx:5` imports `./CommandLog` without the extension every other import in `web/src` uses (`web/src/SlotTable.tsx:57`). Reachable states are handled: empty at `web/src/CommandLog.tsx:61-67`, all four statuses at `web/src/command-log-model.ts:35-47`, bounded long content at `src/edge/pool-object.ts:192` inside a scrollable `LayoutContent`; every Astryx import resolves in 0.7.17 (`component --list`, `dist/*/*.d.ts`) | See Commands-F9 |

## Findings

### Commands-F1: Every command is wrapped in a `Card`, and the marker-and-rail composition is not a shipped Astryx pattern
- Severity: high
- Status suggestion: ready-for-agent
- Evidence: `web/src/CommandTimeline.tsx:143` (`<Card variant="muted" padding={3}>` per command in the full variant), `web/src/CommandTimeline.tsx:46` (a second fixed-size `Card` as the marker), `web/src/CommandTimeline.tsx:51-59` (a vertical `Divider` rail), `web/src/CommandTimeline.tsx:24-31` (the comment attributing both to "the timeline template style")
- Reference:
  - `web/AGENTS.md:23`, "Dense data = rows (Table, List/Item), not Card-wrapped lists."
  - `astryx docs principles`, rule 3, "Dense data renders as rows (Table, List/Item), edge-to-edge with dividers; Card is for widgets, galleries, and discrete items"; anti-pattern "Wrapping every list item or page section in a Card".
  - `astryx docs layout/structure`, "Card or rows", "records render as rows, Table for columnar and List for single-line; a self-contained widget or hard boundary is a Card", and the anti-pattern "Card soup: each record wrapped in its own Card instead of rendered as rows".
  - `astryx component Card --dense`, "Card is for discrete items with clear interaction boundaries… Cards are NOT the default… Ask: 'could I reorder or remove this independently?' If no, don't use a card." A command entry cannot be reordered or removed independently.
  - The one shipped timeline that is the same job: `pages/incident-console/page.tsx:477-491`, `List density="compact"` + `ListItem label description endContent={<Timestamp format="time" color="secondary" />}`.
  - The two shipped card-per-entry activity lists: `pages/detail-page/page.tsx:541-570` and `pages/work-item-detail/page.tsx:737-774`. Both use `Avatar` for identity and `Card variant="muted" padding={3}` only around a comment body (`work-item-detail/page.tsx:745-747,760-769`: an event is one line and gets no bubble). Neither is a status log.
  - Claim check, all against the installed 0.7.17 assets in `web/node_modules/@astryxdesign/cli/assets/templates`: `template --list` (57 page templates, no timeline page), `search "timeline"` (3 hits: `dashboard-progress`, `detail-page`, `SegmentedControlItemBasic`), `search "activity feed"`, `search "log"`, `search "feed"`, `component --list` (174 components, no `Timeline`, `Feed` or `Log`; the nearest are `List`, `ListItem`, `Item`, `Table`, `ScrollableArea`, `Timestamp`, `AvatarStatusDot`). `grep -rn 'orientation="vertical"'` over the assets finds only toolbar, breadcrumb and tab separators (`pages/work-item-detail/page.tsx:395,399`, `pages/kanban-board/page.tsx:791-795`, `pages/canvas-editor/page.tsx:2070,2379,2434`), every one of them sized by an `xstyle` height, never a rail between entries. No shipped template renders a fixed-size `Card` as a timeline marker, and no shipped template puts a `StatusDot` inside a `Card` marker (the two `StatusDot`-in-`Card` hits are a KPI tile at `pages/dashboard-alert-rail/page.tsx:852-862` and a form group at `pages/form-wizard-vertical/page.tsx:1197-1208`). **The attribution at `web/src/CommandTimeline.tsx:24-31` is unsupported for the marker card and the rail**; only the muted card around an entry body has shipped precedent, and there it belongs to a comment thread, not a command log.
- Fix: replace the entry composition with `List` + `ListItem`, `<List hasDividers edge="bleed" density="balanced">` wrapping one `<ListItem itemKey={row.id} startContent={<StatusDot variant={row.statusTone} label={row.statusDescription} />} label={<HStack gap={2} vAlign="center"><Text weight="semibold">{row.actionLabel}</Text>{hasSlot ? <Text color="secondary">{row.slotLabel}</Text> : null}</HStack>} description={<Text type="supporting" color={row.hasResult ? undefined : "secondary"}>{row.resultLabel}</Text>} endContent={…time and status…} />` per command, and delete `CommandMarkerColumn`, the `Card` at `:143` and the `Divider` rail. Keep the `data-testid` values `command-row`, `command-status`, `command-result` on the row and its cells; `ListItem` accepts `data-*` through `BaseProps` (`dist/BaseProps.d.ts`). If the marker's muted square is wanted, `AvatarStatusDot` (`@astryxdesign/core/Avatar`) is the Astryx surface for "identity plus status dot", not a hand-sized `Card`, but it carries `variant: 'success' | 'neutral' | 'error'` only, so it cannot express the four command states without an `icon`.
- Behaviour change: yes, entries lose the muted card background and the vertical rail, and become a semantic `<ul>`/`<li>` list with row dividers. Before: a column of muted cards joined by a rail, no list semantics. After: edge-to-edge rows with dividers, announced as a list. The browser scenario asserts one `command-rail` per gap between rows (`scripts/cockpit-scenario.mts:1613-1621`), so that assertion must be updated in the same change.
- Needs human verification: yes, whether the operator wants the timeline look kept. The spec maps Commands to "no timeline template exists; entries judged on their own", and the user weighted look and usage; dropping the rail is a visible change that should be a decision, not a default.

### Commands-F2: The full variant has no responsive contract, so the Commands destination never uses the compact entry the component already has
- Severity: high
- Status suggestion: ready-for-agent
- Evidence: `web/src/CommandTimeline.tsx:70-75` (`isCompact` is a prop, default `false`), `web/src/CommandLog.tsx:69` (the only call that omits it), `web/src/SlotTable.tsx:617` (the only call that sets it, from inside the slot Inspector), `web/src/CommandTimeline.tsx:145-157` and `:168-184` (two `HStack`s with no `wrap`)
- Reference: `web/src/table-view.ts:7-8` defines `COMPACT_SURFACE_QUERY` as "the surface breakpoint where a docked inspector becomes a sheet" and both sibling Destinations read it (`web/src/SlotTable.tsx:204`, `web/src/ExitTable.tsx:422`). `astryx docs layout/responsive`, "Write the responsive contract down for every region before you call the layout done", and "Wire a breakpoint in CSS that the contract comment never mentions" is an anti-pattern. The compact entry is the app's own answer for a narrow surface and it exists; nothing selects it on the Commands destination.
- Fix: in `CommandLog`, read the shared breakpoint and pass it down, `const isCompactSurface = useMediaQuery(COMPACT_SURFACE_QUERY)` (`@astryxdesign/core/hooks`) and `<CommandTimeline rows={rows} hasSlot hasTestIds isCompact={isCompactSurface} />`; add `wrap="wrap"` to the meta `HStack` at `web/src/CommandTimeline.tsx:168` and to the action/slot `HStack` at `:145` so a long issuer or slot name cannot push the row sideways.
- Behaviour change: yes, at `(max-width: 768px)`, or `(max-width: 1024px) and (pointer: coarse) and (hover: none)`, the Commands destination renders the compact entry (28px marker, no card, result clamped to two lines). Before: the full entry at every width.
- Needs human verification: yes, the rendered fit at 390px. The scenario already asserts that no ancestor of a command row overflows at narrow width (`scripts/cockpit-scenario.mts:1836-1850`), but the render pass is separate and I did not run it. Also decide whether `issuerLabel` must survive on a phone: the compact branch does not render it (`web/src/CommandTimeline.tsx:99-114` versus `:168-184`), so switching the destination to compact drops "who issued this" at narrow width.

### Commands-F3: Command times are hand-formatted text with no date and no timezone; `Timestamp` owns this job
- Severity: medium
- Status suggestion: ready-for-agent
- Evidence: `web/src/command-log-model.ts:77-84` (`formatCommandTime` builds `HH:MM:SS` from local `getHours`/`getMinutes`/`getSeconds`), `web/src/command-log-model.ts:16-17` (the model carries only the label, not `issuedAt`), `web/src/CommandTimeline.tsx:94-96` and `:169-174` (the label rendered as `Text`)
- Reference: `astryx component Timestamp --dense`, `value` (unix seconds or ISO), `format` including `'time'` and `'date_time'`, `isTimezoneShown`, and a copyable hover card by default. The app already uses it (`web/src/SlotTable.tsx:587-590`, `format="date_time"`). The shipped timeline uses it (`pages/incident-console/page.tsx:486`; `pages/work-item-detail/page.tsx:753-758`). The Command log is "the chronological record of commands" (`GLOSSARY.md:188-190`) and holds up to 50 entries (`src/edge/pool-object.ts:192`), which on a quiet pool spans days, with time-of-day only, entries from different days are indistinguishable and the record cannot be read in order.
- Fix: carry the raw instant on the model (`issuedAt: command.issuedAt` in `commandRowModel`) and render `<Timestamp value={Math.floor(row.issuedAt / 1000)} format="date_time" color="secondary" />` in the entry's meta row, or `format="time"` with `isTimezoneShown` if the date belongs in a tooltip (`tooltipEntries` can add the date row). Keep `formatCommandTime` only if a 24-hour `HH:MM:SS` string is a hard requirement.
- Behaviour change: yes, entries gain a date (and, if `isTimezoneShown` is set, a zone abbreviation). Before: `14:03:22`. After: e.g. `Dec 12, 2026, 14:03`. The scenario asserts a `/\d{2}:\d{2}:\d{2}/` match in each row's text (`scripts/cockpit-scenario.mts:1583`), so that assertion must be revisited in the same change.
- Needs human verification: yes, whether the operator needs the date on the row, and whether the scenario's time regex is a contract or an artefact of the current formatter.

### Commands-F4: The empty state uses the compact variant on a full page and offers no next step
- Severity: medium
- Status suggestion: ready-for-agent
- Evidence: `web/src/CommandLog.tsx:62-67` (`EmptyState isCompact title="No commands yet" description="…Use the Start, Stop, Drain or Rotate actions on a slot."`), against `web/src/SlotTable.tsx:750-761` and `web/src/ExitTable.tsx:1048-1053` (default variant, no `isCompact`)
- Reference: `astryx component EmptyState --dense`, `isCompact`: "Enables compact variant w/ reduced spacing for constrained areas". The Commands content region is a full page, not a constrained area. `table-page` renders the default variant with an `actions` slot (`pages/table-page/page.tsx:941-951`), and the Slots empty state offers "Open Config" (`web/src/SlotTable.tsx:753-760`) rather than only describing where to go.
- Fix: drop `isCompact`; keep `title`, `description` and `data-testid="commands-empty"` (the scenario waits on it, `scripts/cockpit-scenario.mts:1181`). If a next step is wanted, add `actions={<Button label="Open Slots" variant="secondary" onClick={…} />}`, but the navigation callback belongs to the shell, so `CommandsDestination` would need an `onOpenSlots` prop from `web/src/CockpitShell.tsx:310-320`.
- Behaviour change: yes, the empty state grows to the default spacing; and, if an action is added, gains a control.
- Needs human verification: yes, whether a cross-Destination action is wanted. Adding it widens `CommandsDestination`'s props and touches the shell, which is outside this screen.

### Commands-F5: The Command log's masthead is pinned in the `Layout` header slot, where `table-page` deliberately keeps it in the scrolling content
- Severity: low
- Status suggestion: needs-info
- Evidence: `web/src/CommandLog.tsx:43-58` (`LayoutHeader hasDivider label="Commands"` wrapping a `Section` with the `Heading`, the count and the stale banner), against `web/src/SlotTable.tsx:683-743` and `web/src/ExitTable.tsx:999-1037`, which do the same
- Reference: `pages/table-page/page.tsx:872-880`, "Title, actions and document facts are one masthead, and it scrolls. The Layout `header` slot would pin it… A document's own title is not chrome… Keep the slot for what stays useful mid-scroll: an app bar, a toolbar, a sticky action row." The Commands header pins a title, a count and the stale banner; the banner is the only part that earns a pin. Because Slots and Exits do the same, this is an app-wide convention rather than a one-screen mistake, and `astryx docs is-my-code-good` says not to flag a documented convention merely for differing from a generic pattern, but nothing in `web/AGENTS.md` documents it.
- Fix: pick one and apply it to all three Destinations. Either record the convention in `web/AGENTS.md` (header slot owns the Destination title; justified because the stale-feed banner must stay visible while the body scrolls), or move the Commands masthead into `LayoutContent` and keep only `staleBanner` in the header slot.
- Behaviour change: yes if the masthead moves, the title and count stop being pinned and scroll away with the log.
- Needs human verification: yes, this is a cross-Destination decision, and the Commands screen is the weakest case for the convention because it has no filters or actions in the header.

### Commands-F6: The log has no `contentWidth`, so entries stretch to the full viewport
- Severity: low
- Status suggestion: ready-for-human
- Evidence: `web/src/CommandLog.tsx:40-43` (`<Layout height="fill" padding={0} …>` with no `contentWidth`), against `web/src/SlotTable.tsx:678-682` and `web/src/ExitTable.tsx:992-997`, which are full-bleed tables where no cap is right
- Reference: `astryx docs layout`, step 1, "Data views take the full width of their region; text, forms and lists sit in a column capped by Layout contentWidth (640 for text and forms, 960 for mixed content)". `table-page` caps at 960 (`pages/table-page/page.tsx:862`). A command log is a list, not a data grid, so on a wide window the result text runs the full width of the window.
- Fix: add `contentWidth={960}` to the `Layout` in `web/src/CommandLog.tsx:40`. `Layout`'s `contentWidth` caps the aligned content in every slot, so the header and the content stay on one content line.
- Behaviour change: yes, on a window wider than 960px the log column is centred and capped; before it spans the window.
- Needs human verification: yes, whether the operator wants a full-width log. Sibling Destinations are full-bleed by design, so a capped Commands column will look different from Slots and Exits beside it.

### Commands-F7: `LayoutContent` has no `label`, so the scrolling region is announced as "Content"
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/CommandLog.tsx:60` (`<LayoutContent padding={4}>`), against `web/src/ExitTable.tsx:1046` (`<LayoutContent padding={4} label="Exits">`); `web/src/SlotTable.tsx:748` also omits it
- Reference: `astryx component LayoutContent --dense`, `label`: "Accessible label for landmark element; also names the region while it scrolls (default 'Content')". With three Destinations under one shell, an unlabelled region is the one a screen-reader user cannot tell apart.
- Fix: `<LayoutContent padding={4} label="Commands">`.
- Behaviour change: no, the accessible name of the scroll region changes from "Content" to "Commands"; nothing visible changes.
- Needs human verification: no.

### Commands-F8: The status dot is a colour-only mark inside the marker, and the status word sits in a different row
- Severity: low
- Status suggestion: ready-for-human
- Evidence: `web/src/CommandTimeline.tsx:46-50` (`Card` marker holding a lone `StatusDot`), `web/src/CommandTimeline.tsx:178-183` (the status word as `Text` in the meta row below the card), `web/src/command-log-model.ts:35-47` (four states mapped to four colours)
- Reference: `astryx component StatusDot --dense` and `dist/StatusDot/StatusDot.d.ts`, "By default the dot conveys status by colour only, which is not accessible in isolation (WCAG 2.1 SC 1.4.1)… pass `icon` so the status carries a non-colour mark"; `isPulsing` exists for activity. The entry does show the server's status word, so the four states are distinguishable without colour and this is not an accessibility blocker, but the dot and the word are in different visual groups, and nothing marks an in-flight command as live. `pages/incident-console/page.tsx:20` states the shipped intent: "StatusDot (severity) and Token (state), not decorative badges."
- Fix: pass a distinct `icon` per status through `StatusDot`'s `icon` prop, rendered as `<Icon icon={…} size="xsm" />` so the icon goes through an Astryx icon surface, and set `isPulsing` for `queued` and `delivered`. Alternatively let `ListItem`'s `startContent` sit beside the label (Commands-F1), which puts the dot and the word in one group.
- Behaviour change: yes, the marker gains a glyph per status, and in-flight commands pulse (respecting `prefers-reduced-motion`).
- Needs human verification: yes, whether four heroicons glyphs are wanted, and which; that is a design choice, and the theme is out of scope for this audit.

### Commands-F9: `CommandsDestination` is a pass-through wrapper, and the entry is duplicated across two branches
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/CommandsDestination.tsx:14-19` (forwards `snapshot` and `staleBanner` unchanged; the only caller is `web/src/CockpitShell.tsx:310`), `web/src/CommandsDestination.tsx:5` (`from "./CommandLog"`, no extension, where `web/src/SlotTable.tsx:57` uses `./CommandTimeline.tsx`), `web/src/CommandTimeline.tsx:80-188` (the same marker, action, slot, status and result rendered twice, once per branch)
- Reference: `astryx docs is-my-code-good`, Code health, "no dead code or wrapper hides a finding". The wrapper adds no frame, no props and no behaviour; `ExitsDestination` and `ConfigDestination` are referenced the same way from the shell, so the wrapper may be the app's Destination convention, in which case it should be documented rather than deleted. The duplicated branches are the larger cost: any fix to the entry (Commands-F1, F2, F3) has to be made twice.
- Fix: either inline `CommandLog` at `web/src/CockpitShell.tsx:310` and delete `CommandsDestination.tsx`, or keep the wrapper and document it as the Destination convention; add the `.tsx` extension to the import. Fold the two branches into one entry that varies only the marker size and where the meta row sits, so `isCompact` becomes a prop on a single composition.
- Behaviour change: no.
- Needs human verification: yes, whether the other Destinations use the same wrapper shape, which decides delete versus document. I read `CockpitShell.tsx` only around the Commands call.

## Not inspected

- ~~Any rendered state.~~ Superseded by `## Rendered evidence` below: the separate render pass produced `app-commands-1440.png`, `app-commands-390.png` and `app-commands-empty-1440.png`, which were examined against `table-page-1440.png` and `table-page-390.png`. The narrow-width overflow assertion (`scripts/cockpit-scenario.mts:1836-1850`) is now visually consistent with `app-commands-390.png` (nothing clips, no ellipsis, the entry card's right edge is 16px inside the viewport), but the scenario itself was still not run. Still unrendered for this screen: the `acked` and `queued` statuses, a missing-result dash, the empty state at 390, the stale-feed banner inside the Commands header, a scrolled position (so the pinned masthead of F5 is unverified), and a 50-entry log.
- The product build, type check, `npm test`, `npm run lint`, `npm run check:issues`, `astryx doctor --built web`, and any accessibility check. None were run, so the "Images and assets" and "Code health" results rest on source only.
- Colour modes: dark-only is intentional (`web/src/main.tsx:33`) and not flagged; no light-mode rendering was considered.
- Locale and RTL behaviour. The four files hard-code English strings (`web/src/CommandLog.tsx:36-37,64-65`, `web/src/command-log-model.ts:43-47`) and `formatCommandTime` uses local wall-clock time; whether the Cockpit supports other locales was not established.
- Long-content rendering with 50 entries in a scrollable `LayoutContent` (`web/src/CommandLog.tsx:60`), the bound is proven in source (`src/edge/pool-object.ts:192,933`) but the scroll behaviour was not rendered. **Partly rendered:** `app-commands-1440.png` carries 8 entries and the 8th card is cut by the viewport bottom (card top y=881 in a 900px frame), so the region does scroll; 50 entries were not rendered.
- Whether the operator needs the date on a command row, and whether `issuerLabel` must survive at narrow width (both raised in Commands-F2 and F3).
- `web/src/SlotControls.tsx` and the other Destinations' own audits; the Inspector's use of the compact timeline (`web/src/SlotTable.tsx:617`) is judged only as a caller.

### Evidence gaps in the installed 0.7.17 CLI

- `template table-page --skeleton` prints `<EmptyState variant="secondary" />`, but 0.7.17's `EmptyStateProps` has no `variant` (`web/node_modules/@astryxdesign/core/dist/EmptyState/EmptyState.d.ts`: `title`, `description`, `icon`, `actions`, `headingLevel`, `isCompact`, plus `BaseProps`). Do not copy `variant` from the skeleton.
- The same skeleton prints `role="main"` on `Layout` and `LayoutContent`. `LayoutContent` documents `role`; `Layout`'s dense docs do not, though `LayoutProps extends BaseProps` accepts it. It is not needed here in any case: `AppShell` already renders `role="main"` (`web/node_modules/@astryxdesign/core/dist/AppShell/AppShell.js:867`), so adding it inside the shell would duplicate the landmark.
- The installed `astryx docs is-my-code-good --full` matches `.scratch/astryx-ui-audit/rubric.md` category for category; no difference to note.
- `data-testid` on `Divider`, `Card`, `EmptyState`, `StatusDot`, `Text` and `Stack` is not listed in the `--dense` prop tables, but it is supported: every one of those prop interfaces extends `BaseProps`, which allows `data-*` (`web/node_modules/@astryxdesign/core/dist/BaseProps.d.ts`). Not a finding.

## Top three fixes

1. **Commands-F1**, replace the per-command `Card` and the hand-built marker rail with `List hasDividers` + `ListItem` (`startContent` `StatusDot`, `label` action and slot, `description` result, `endContent` time and status), matching `pages/incident-console/page.tsx:477-491`. Keep the `command-row`, `command-status` and `command-result` test ids; update the `command-rail` assertion in `scripts/cockpit-scenario.mts:1613-1621`.
2. **Commands-F2**, drive `isCompact` from the app's own `COMPACT_SURFACE_QUERY` (`web/src/table-view.ts:8`) inside `CommandLog`, and add `wrap="wrap"` to the two `HStack`s that carry slot, issuer and status, so the Commands destination has the responsive contract both siblings have.
3. **Commands-F3**, carry `issuedAt` on `CommandRowModel` and render `Timestamp` instead of the hand-built `HH:MM:SS` string, so a log that spans days can be read in order; revisit the `/\d{2}:\d{2}:\d{2}/` assertion at `scripts/cockpit-scenario.mts:1583`.

## Rendered evidence

Produced by the separate render pass documented in `/tmp/opencode/astryx-ui-audit/manifest.md`
(no server, scenario or build was run for this pass; the app was not modified). Measurements below
are pixel readings of the PNGs. Both themes render the same colour tokens; the local `tuxpool`
theme differs from Astryx `neutral` only in `theme.components` spacing and element sizes on
`section` and `table-row`, so **no density difference on Sections or table rows is scored here**.

### Shots examined

| File | Kind | Viewport | State read |
|---|---|---|---|
| `shots/app-commands-1440.png` | app | 1440×900 | Commands destination, 8 entries (7 `failed` and 1 `delivered` readable; the 8th entry's meta row is cut by the frame), live feed |
| `shots/app-commands-390.png` | app | 390×844 | same 8 entries at phone width, nav collapsed to the app bar |
| `shots/app-commands-empty-1440.png` | app | 1440×900 | empty list, "No commands yet" |
| `templates/table-page-1440.png` | template | 1440×900 | `table-page` default render (populated invoice) |
| `templates/table-page-390.png` | template | 390×844 | same at phone width |
| `shots/app-exits-empty-1440.png` | app | 1440×900 | read only as the app-internal like-for-like for the **default** `EmptyState` variant (same theme) |

### Header region, app against `table-page`

| # | What differs | Shots | Classification |
|---|---|---|---|
| H1 | The app's masthead is a `LayoutHeader` band 72px tall with a full-width 1px divider under it (y=72, x 296→1439 at 1440; y=120, x 0→389 at 390). The template's masthead has no divider and no header band, it is the first block of the scrolling content. | `app-commands-1440.png`, `app-commands-390.png` vs `table-page-1440.png`, `table-page-390.png` | `deviation from template` (low). App-wide: `app-exits-empty-1440.png` shows the same divider under the Exits toolbar, so it is a convention, not a one-screen slip, same framing as F5. |
| H2 | Whether the masthead stays pinned while the log scrolls, the whole point of F5, cannot be read from a top-of-page screenshot. | all four shots are at scroll top | `not captured` (no scrolled shot). F5 stays a source claim. |
| H3 | The app puts the record count inline with the H1 ("Commands  8 commands", supporting/secondary, cap height 8px against the H1's 16px). The template puts record-level facts in a `MetadataList` below the title (label above value, 4 columns at 1440, 1 column at 390). | `app-commands-1440.png` vs `table-page-1440.png`, `table-page-390.png` | `deviation from template` (low). Undocumented: `GLOSSARY.md:192-194` defines **Summary line** for the slot table only, and `web/AGENTS.md` documents no header convention. Slots and Exits also keep counts out of a `MetadataList`, so this is an app-wide shape. |
| H4 | The app masthead has no action and no toolbar; the template has "Download PDF" beside the title and a SegmentedControl + search row. | same | Not scored, the template's action and toolbar are invoice content (download, line-item filters); the Commands destination has no action and no filter in the app's own model, and `spec.md:33` scopes Commands to "header and empty state against `table-page`". |
| H5 | Title type scale is like-for-like: H1 cap height 16px in `app-commands-1440.png` (y 28→43), `app-slots-1440.png` (y 28→43) and `table-page-1440.png` (y 24→39). | all three | No difference, recorded so the header comparison is not mistaken for a type-scale deviation. |
| H6 | At 390 the template's masthead keeps the action beside the title and stacks the facts; the app's header is the title, the count and the divider. Nothing wraps or collides in either. | `app-commands-390.png` vs `table-page-390.png` | No difference beyond H1 and H3. |

### Empty state

| # | What differs | Shots | Classification |
|---|---|---|---|
| E1 | The compact variant is visible in the type: title cap height 10px (y 109→118) and description cap height 8px, against 12px and 10px for the default variant in the same theme. This is `EmptyState`'s own `isCompact` swap to `--text-label-size` / `--text-supporting-size`. | `app-commands-empty-1440.png` vs `app-exits-empty-1440.png` | `deviation from rubric`, confirms F4 with a measurement rather than a prop read. |
| E2 | The description wraps to three lines in a ~340px measure with a one-word last line ("slot.", 19px wide at x 860→879). The compact container adds `padding-inline: var(--spacing-4)`, which narrows the 360px `EmptyState` measure further; dropping `isCompact` widens it to 360px but the copy is long enough that the orphan would survive. | `app-commands-empty-1440.png` | `deviation from rubric` (low, polish). Copy length is the main cause, not only the variant. |
| E3 | No `icon` and no `actions` slot: the block is title + description only. The template's `EmptyState` source carries an `actions` Button ("Clear filters"). | `app-commands-empty-1440.png`; template side | App side `deviation from rubric` (F4, next step); **template side `not captured`**, both template shots render the populated invoice, so the template's empty state was never on screen. |
| E4 | Placement: the block starts 37px below the header divider and is top-aligned in the content region, not vertically centred (title y=109 in a region spanning y 72→900). The default variant in `app-exits-empty-1440.png` starts 60px below its own divider, so the two are not directly comparable. | `app-commands-empty-1440.png`, `app-exits-empty-1440.png` | `not captured` for a template comparison, no rendered template empty state exists to compare against. |
| E5 | The empty state at phone width. |, | `not captured` (only a 1440 empty shot exists). |

### Entries, judged on their own (no timeline template exists)

| # | What the render shows | Shots | Classification |
|---|---|---|---|
| N1 | Every entry is a muted card 1055px wide and 68px tall (x 368→1423, y 97→164) at 1440; at 390 it is 306px wide (x 68→373). Entry pitch is 112px. | `app-commands-1440.png`, `app-commands-390.png` | `deviation from rubric`, F1 (`web/AGENTS.md:23`, `astryx docs principles` rule 3: dense data renders as rows). |
| N2 | The marker is a second muted card, 40×40 (x 316→356, y 90→128 at 1440; x 16→56, y 137→176 at 390), holding an 8px dot. The rail is a 1px hairline at the marker's centre x (336 at 1440, 36 at 390) in `#3C3C3C` on a `#262626` surface, 22 luminance steps, very faint, drawn only in the gaps (7 segments of 72px for 8 entries, y 129→200, 241→312, … 801→872) and stopping 2px short of the next marker. | `app-commands-1440.png`, `app-commands-390.png` | `deviation from rubric`, F1. The rail is legible only as a hint; the "unbroken rail" the code comment at `web/src/CommandTimeline.tsx:24-31` describes is 7 disconnected hairlines on screen. |
| N3 | The marker card and the entry card are the **same** fill (`#1B1B1B`) on a `#262626` surface, so the marker reads as a detached chip beside the entry rather than as an anchor on a rail. | `app-commands-1440.png` | `deviation from rubric`, F1 composition, not a theme difference (both are `Card variant="muted"`). |
| N4 | Status is carried by dot colour alone: `failed` renders `#FFAEA7`, `delivered` renders `#F1F1F1`, near-white, which reads as "no status" rather than as a state. The status word sits in the meta row below the card, about 90px to the right of and 50px below the dot, so dot and word are in different visual groups. | `app-commands-1440.png`, `app-commands-390.png` | `deviation from rubric`, F8. The tone mapping itself is the app's (`web/src/command-log-model.ts:35-40`, `delivered` → `accent`); no palette change is proposed. |
| N5 | The meta row (time, issuer, status) sits **outside** the card, below it, in secondary text. The card therefore holds only action, slot and result, and the entry's own metadata is visually a separate group. | `app-commands-1440.png`, `app-commands-390.png` | `deviation from rubric`, F1/F8. |
| N6 | Density: 7 complete entries plus the top edge of the 8th fit in the 900px frame at 1440 (8th card top y=881); at 390, 5 complete plus the 6th (y=829 in 844px). The template's table shows 16 rows at a 35px pitch in the same 900px frame. | `app-commands-1440.png`, `app-commands-390.png` vs `table-page-1440.png` | `deviation from rubric`, the single most visible difference on the screen, and the practical cost of F1. |
| N7 | At 1440 the widest text inside an entry card is 296px of the 1055px card (28% used, 72% empty), so the full-width card is mostly background. | `app-commands-1440.png` | `deviation from rubric`, F6 (no `contentWidth`). |
| N8 | The template side of F6 is **not** confirmed by the render: `table-page-1440.png` shows the H1 at x=17 and the action's right edge at x=1423, i.e. the full 1440 window, although the scaffold sets `contentWidth={960}` (`templates/table-page/page.tsx:862`). `shell-side-nav-1440.png`, which sets `contentWidth={768}`, *does* show a capped, centred column, so the throwaway template render app does not reproduce `table-page`'s internal content-width alignment. | `table-page-1440.png`, `shell-side-nav-1440.png` | `rendering artefact` (the bare-page render app lacks whatever context `Layout`'s internal alignment needs; cause not established from the PNGs). Consequence: F6's app-side observation stands, but its template reference must not be scored from these shots. |
| N9 | Times render as 24-hour `HH:MM:SS` with tabular numbers and no date, no zone: 18:14:53 → 18:21:17 across the 7 readable entries. All are from one day, so the render cannot show the multi-day ambiguity F3 describes. | `app-commands-1440.png`, `app-commands-390.png` | `deviation from rubric`, F3 confirmed for the format; the multi-day failure remains a source argument. |
| N10 | **F2 confirmed at the breakpoint:** at 390 the entry is the *full* variant, 40px marker, muted card, meta row below it, pixel-identical in structure to 1440. The compact variant (28px marker, no card, result clamped to two lines) never appears on the destination. | `app-commands-390.png` vs `app-commands-1440.png` | `deviation from rubric`, F2. |
| N11 | At 390 the result wraps rather than truncates: "stale: no acknowledgement before the deadline" takes two lines and the card grows to 88px (y 145→232) against 68px for a one-line entry (y 277→344). No ellipsis, no clipping, no horizontal overflow, the card's right edge is 16px inside the viewport and the meta row fits on one line. | `app-commands-390.png` | No deviation, the full variant has no `maxLines` (`web/src/CommandTimeline.tsx:158-165`), and the render is consistent with the scenario's no-overflow assertion, which was not run. |
| N12 | The template's own narrow behaviour is truncation ("Discovery work…" at 390); the app's is wrapping. Different components, so not comparable. | `table-page-390.png` vs `app-commands-390.png` | Not scored, recorded so the difference is not read as a defect. |

### Not captured (Commands screen)

- `acked` and `queued` statuses: no row of either was on screen (`manifest.md`, "Commands"), so the four-tone map is verified for two of four states only.
- A missing-result row (the em dash placeholder of `web/src/command-log-model.ts:33,60`): every captured row has a result.
- The stale-feed banner inside the Commands header (`web/src/CommandLog.tsx:54`): the offline shots are of Slots.
- A scrolled Commands view, so the pinned masthead (F5) and the `LayoutContent` scroll behaviour are unverified.
- The empty state at 390, and a 50-entry log.
- No acknowledged command row appeared on screen, so nothing here passes for the `acked` state.

### Render corrections to the source findings above

- **F6's template reference is unconfirmed.** `table-page` is cited as capping at 960; the rendered template spans the full window (N8). Keep the finding, drop the template as its evidence, or re-render the template inside a shell.
- **F4 gains a mechanism.** `isCompact` also adds `padding-inline: var(--spacing-4)` to the container, which narrows the description measure and contributes to the three-line wrap (E2); the fix in F4 should be read as "type scale + measure", not type scale alone.
- **F1's rail description is stronger in the render than in the source.** The comment at `web/src/CommandTimeline.tsx:24-31` says the entries sit on "one unbroken rail"; the render shows 7 disconnected 1px hairlines that stop 2px short of the marker they lead to (N2).
