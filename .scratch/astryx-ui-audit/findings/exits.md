# Exits, source audit

- Revision: `a55bc95e94ccb076f58b82237299b116af54fec3`
- Template: `table-page` (closest of the two the spec chose), **but see Exits-F1: the screen is a
  verbatim scaffold of the shipped `table-filter` template, which is neither candidate.** Evidence for
  `table-page` over `table-inbox`: the Inspector is secondary evidence, not the primary reading surface
  (a `MetadataList` plus one action, `web/src/ExitTable.tsx:769-955`), there is no triage, no row
  selection and no per-row action set, so the split-pane queue shape of `table-inbox` does not apply.
- Files in scope: `web/src/ExitTable.tsx`, `web/src/ExitsDestination.tsx`, `web/src/exit-lease-model.ts`
- Astryx: 0.7.17 (project CLI)

References scaffolded from the installed CLI into `/tmp/opencode/astryx-templates/` and read as
source: `table-page`, `table-inbox`, `table-filter` (page templates) and
`AlertDialogDeleteConfirmation`, `DialogWithSubtitle` (blocks). Sibling read for comparison:
`web/src/SlotTable.tsx`, `web/src/table-plugins.ts`, `web/src/table-view.ts`. Shell read for the
surface and landmark: `web/src/CockpitShell.tsx`. Checks run: `astryx doctor` (23 pass / 0 warn),
`astryx doctor --built .` (25 pass / 1 warn / 0 fail), `npm run lint` (typecheck + knip, exit 0).

## Rubric

| Category | Result | Evidence | Fix |
|---|---|---|---|
| App fit and task completion | needs work | `web/src/ExitTable.tsx:178-196`, `:417-421`, `:563-602`, `:771-953`, `:957-989`, `:993-1083` are the `table-filter` template's blocks, not `table-page`'s frame; `web/src/ExitTable.tsx:315-319` makes the Probe column's sort a no-op; `web/src/ExitTable.tsx:145-147` claims the Status column stays visible beside the open Inspector while the nine default columns' floors (`:264-366`) exceed the space left by a 380–560px panel and a 300px rail | F1, F3, F12 |
| Astryx components | needs work | `web/src/ExitTable.tsx:563-602` opens a row from the `<tr>` where `component Table --detail full` documents a `Link`/`Button` in `renderCell`; `web/src/ExitTable.tsx:1087-1156` confirms a destructive rotate with `Dialog purpose="form"` where `component AlertDialog` is the documented owner; `web/src/ExitTable.tsx:728-752` hand-rolls column settings the sibling gets from `useTableColumnSettingsState`. No raw HTML element, `className`, inline `style` or `class` exists in the three files (grep for `<div`, `<span`, `<tr`, `<td`, `<button`, `<a `, `<svg`, `<img`, `className=`, `style={{` returns nothing) | F2, F4, F5 |
| Icons | good | `web/src/ExitTable.tsx:43-47` imports three `@heroicons/react` components; two render only through Astryx icon surfaces, `IconButton icon={<Icon icon={XMarkIcon} size="sm" />}` (`:791-798`) and `Button endContent={<Icon icon={ViewColumnsIcon} size="sm" />}` (`:1019-1024`). No raw `<svg>` in the three files. The third import is dead (F11) | none |
| Styling | needs work | `web/src/ExitTable.tsx:178-196` is the app's only `stylex.create` and its only `astryx doctor --built` warning ("`src/ExitTable.tsx:178` a `stylex.create` declaration: use a component prop or token first"); `:191` writes the CSS variable `Table.doc.mjs:150-158` marks `private: true`; `:179-183` repaints a surface `AppShell` already paints. Three of the four rules are copied from `table-filter`; the fourth (`detailPanel.minWidth: 0`, `:193-195`) has no prop equivalent, `component VStack` exposes `width`/`height`/`maxWidth`/`minHeight` and no `minWidth`. Literal widths are **not** findings: `useResizable` `defaultSize`/`minSize`/`maxSize` (`:417-421`), `Popover width` (`:1016`) and `Dialog width` (`:1097`) are each documented pixel props, and `docs layout` says "raw px only for structural widths"; `docs spacing --full` covers padding, gap and margin only. `colorVars` from `@astryxdesign/core/theme/tokens.stylex` (`:42`) is the import `docs tokens/tokens-usage` shows, and the module is in the package's `exports` map | F6, F7 |
| Layout | needs work | `web/src/ExitTable.tsx:968-975` gives `LayoutPanel` a `label` and no `role`, so nothing announces it. The frame itself is template-correct: `Layout height="fill" padding={0}` with `LayoutHeader` (`:999-1041`), `LayoutContent padding={4}` (`:1046`) and the panel in `end` (`:997`) is `table-filter`'s frame, and `LayoutPanel` scrolls by default (`isScrollable` = `true`), so the 15-row Inspector does not need a scroll prop. `LayoutContent` correctly omits `role="main"`, `AppShell` already renders one (`AppShell.tsx:1271`) | F8 |
| Images and assets | good | No image, illustration, video or other asset is rendered or referenced by the three files (grep for `<img`, `<svg`, `url(`, `import .*\.(png\|jpg\|svg\|woff)` returns nothing). Fonts are owned by `web/index.html`, `web/src/globals.css` and the theme, outside this screen's scope | none |
| Code health | needs work | `web/src/ExitTable.tsx:315-319` sorts on `probe`, a key `ExitRow` (`:82-115`) does not have; `web/src/ExitTable.tsx:44` imports `ChevronDownIcon` and never uses it; `web/src/ExitTable.tsx:129-143` restates every column header that `:259-381` already declares. `npm run lint` passes (typecheck + knip, exit 0), so neither the dead import nor the dead sort key is caught by the gate. All public imports resolve against the installed package (`Layout/index.ts:46,65-79`, `Table/index.ts:30-62`, `hooks/index.ts:15,66`, `Resizable/index.ts`) | F3, F11 |

## Findings

### Exits-F1: The screen is scaffolded from `table-filter`, a template the spec did not choose for Exits
- Severity: high
- Status suggestion: ready-for-human
- Evidence: `web/src/ExitTable.tsx:178-196`, `:417-421`, `:563-602`, `:662-726`, `:728-767`, `:769-955`, `:957-989`, `:993-1083`
- Reference: `/tmp/opencode/astryx-templates/table-filter/page.tsx` is block-for-block the same screen.
  The `stylex.create` rules match (`pageShell` `:1297-1311`, `clickableRow` `:1756-1758`, `activeRow`
  `:1763-1769`, `detailPanel` `:1779-1781`), including the comments. `useResizable({defaultSize: 380,
  minSize: 320, maxSize: 560})` is identical (`:2236-2240`). The row-activation plugin is identical
  (`:2735-2775`). The Inspector body is identical, `Section variant="transparent" padding={4}`,
  `IconButton label="Close details" variant="ghost" size="sm"`, `Divider`, `MetadataList
  columns="single" label={{position: 'start', width: 104}}` (`:4160-4270` vs `ExitTable.tsx:771-953`,
  including the 104px label column at `:836`). The panel block is identical, comment included
  (`:4316-4338` vs `ExitTable.tsx:957-977`), as is the `BottomSheet height="tall" padding={0}`
  (`:4346-4355` vs `:979-989`). The frame is identical, down to the header label's wording:
  `LayoutHeader hasDivider label="Job filters and table actions"` (`:4369`) vs
  `label="Exit filters and table actions"` (`:999`), and `LayoutContent role="main" padding={4}
  label="Service jobs"` (`:4516`) vs `padding={4} label="Exits"` (`:1046`). Spec decision 7 maps Exits
  to `table-page` or `table-inbox`; spec decision 2 makes "the Astryx templates as shipped" the
  yardstick, and this is one of them, just not one of the two named.
- Fix: a person picks one of two paths. (a) **Adopt `table-filter` as Exits' template** in the spec
  and treat the current frame as correct; then F2, F6, F7, F9 and F10 are judged against
  `table-filter`, not `table-page`. (b) **Rebuild to `table-page`**: move the `Heading level={1}`, the
  stale banner, the filter row and the rotate status line out of the `Layout` `header` slot into the
  `content` slot (`table-page/page.tsx:112-119` and `:872-879`: "**The masthead scrolls.** … A
  document's own title is not chrome"), add the template's `TextInput` free-text box and
  `SegmentedControl` scope toggle (`:914-937`), and move the per-field cuts into `filter:` +
  `useTableFiltering`/`useTableFilterState` with `variant="popover"` (`:799-811`).
- Behaviour change: yes, under (b) the title, stale banner, filters, View options and the rotate
  status line stop being pinned and scroll with the table; a search box and a scope toggle appear and
  the two `Selector`s move into column popovers. Under (a) nothing changes on screen.
- Needs human verification: yes, which template the user wants for Exits. `table-filter`'s own
  docstring ("Table page driven by a row of filter selectors … Clicking a row opens its details in the
  end panel") describes this screen better than `table-page` does.

### Exits-F2: Row activation is a hand-wired `<tr>` plugin, which `component Table` rules out as the only way to open a row
- Severity: high
- Status suggestion: ready-for-human
- Evidence: `web/src/ExitTable.tsx:563-602`
- Reference: `component Table --detail full`, Best Practices: "To open a row (go to a detail page,
  open a side panel), put a Link or a Button in the row's main cell with renderCell. Table has no
  row-click prop. A click handler on the `<tr>` cannot be reached with the keyboard or a screen
  reader, so do not use it as the only way to open a row." The doc's own example is exactly this
  screen's job: "Open a row in a side panel", `renderCell: user => <Button label={user.name}
  variant="ghost" onClick={() => setOpenId(user.id)} />`. The plugin is nevertheless verbatim
  `table-filter` (`:2735-2775`) and `table-inbox` (`:1142-1188`) practice, so the templates and the
  component doc disagree. The plugin does add `tabIndex: 0` and an Enter/Space handler, so the
  keyboard is not locked out, but the focused element is a `<tr>` with no role and no accessible
  name, so a screen reader announces row cells rather than a control. Spec decision 13 anticipates
  this change and requires the before/after to be stated.
- Fix: render the address cell as the opener and drop the plugin, `address.renderCell: row => <Button
  label={row.address} variant="ghost" onClick={() => setActiveId(row.id)} />` (keep
  `data-testid={`exit-address-${row.address}`}` or the existing row testid via `rowTestIdPlugin`), keep
  `aria-current` on the row through `transformBodyRow` if the open state should still be announced, and
  delete `styles.clickableRow` (`:184-186`) with it, since a row that is no longer a pointer target
  should not show a pointer cursor. If the whole-row click is kept for pointer users, keep the plugin
  **and** add the `Button` so the row is not the only way in.
- Behaviour change: yes, before: the whole row is a pointer target, `tabIndex: 0` sits on the `<tr>`,
  Enter/Space on the focused row opens the Inspector, and the only affordance is `cursor: pointer`.
  After: only the Exit cell opens the Inspector; it is a real button with a name, focus ring and
  Enter/Space from the tab order; clicking elsewhere in the row does nothing. `data-testid="exit-row-*"`
  stays on the row (`web/src/table-plugins.ts:11-25`), and no scenario step clicks an exit row today
  (`scripts/cockpit-scenario.mts` references `exit-row-` only for text assertions at `:937-950`,
  `:1012-1013`, `:1081`).
- Needs human verification: yes, the render pass has to confirm the ghost `Button` in the address
  column reads as the row's primary control at `density="balanced"` and does not break the truncated
  address layout (`textOverflow="truncate"`, `proportional(2, {minWidth: 120})`).

### Exits-F3: The Probe column's sort control does nothing
- Severity: medium
- Status suggestion: ready-for-agent
- Evidence: `web/src/ExitTable.tsx:315-319` (`key: "probe"`, `sortable: true`), row type `web/src/ExitTable.tsx:82-115`
- Reference: `sortable: true` means "sortKey = column.key" (`Table/types.ts:152-176`), and the default
  comparator reads `a[sortKey]`/`b[sortKey]` (`Table/plugins/sortable/useTableSortableState.tsx:176-204`).
  `ExitRow` has `probedCountry` and `rawProbedCountry` and no `probe`, so every row compares
  `undefined` and the sort is a stable no-op while the header still offers the control. The
  `table-page` template names this exact failure: "**Sort keys default to the column key, so derived
  columns need comparators.**" (`table-page/page.tsx:74-78`). The sibling columns already do it right:
  `role` uses `{sortKey: "depth"}` (`:272`), `lease` `{sortKey: "leaseLabel"}` (`:305`), `age`
  `{sortKey: "ageMs"}` (`:360`).
- Fix: `sortable: {sortKey: "rawProbedCountry"}` on the `probe` column (`:319`), or add a comparator
  for `probe` to `useTableSortableState` (`:554-560`) if the dash placeholder should sort last.
- Behaviour change: yes, before: clicking the Probe header re-renders the same order. After: rows sort
  by the geo endpoint's last probed country, with the em dash rows grouped by the fallback string.
- Needs human verification: no

### Exits-F4: The rotate confirmation is a `Dialog` with `purpose="form"`
- Severity: medium
- Status suggestion: ready-for-agent
- Evidence: `web/src/ExitTable.tsx:1087-1156` (`purpose="form"` at `:1098`, `variant="primary"` at `:1146`)
- Reference: `component AlertDialog --dense` is the documented owner, "AlertDialog confirms
  destructive/irreversible action (delete, revoke access, discard changes)", implements the WAI-ARIA
  APG alert-dialog pattern (`role="alertdialog"`, `aria-labelledby`, `aria-describedby`, no
  outside-click dismissal, Escape cancels, **initial focus on Cancel**), and defaults
  `actionVariant="destructive"` with `isActionLoading` for the pending state. The shipped
  `AlertDialogDeleteConfirmation` block uses it for exactly this. The app's own doc conflict is real
  and should be recorded: `component Dialog --dense` also says "Use for delete confirmations", and the
  `DialogWithSubtitle` block builds a confirmation with the same `Dialog` + `Layout` +
  `DialogHeader` + `LayoutContent` + `LayoutFooter` shape the app uses, but with
  `purpose="required"` ("Cannot be dismissed by Escape or backdrop click; the user must explicitly
  choose an action"), not `purpose="form"` ("disables backdrop click after interaction"). Rotate is
  irreversible in the app's own words: "The old exit is released and a fresh address is leased"
  (`:1118-1120`). One constraint blocks a straight swap: `AlertDialog` in 0.7.17 takes `title` and
  `description` strings and has **no `children`** (`AlertDialog/AlertDialog.tsx:90-158`), so the
  in-dialog error `Banner` (`:1121-1128`) cannot move into it.
- Fix: either (a) switch to `<AlertDialog isOpen onOpenChange={...} title={`Rotate ${ip}:${port}?`}
  description={...} actionLabel="Rotate exit" actionVariant="destructive"
  isActionLoading={rotateRequest.isPending} onAction={() => void confirmRotate()} />` and surface the
  refusal in the `rotate-status` line the header already renders (`:1029-1038`), which is where the
  command's outcome is reported anyway; or (b) keep `Dialog` and change `purpose="form"` to
  `purpose="required"` so the confirmation cannot be dismissed by backdrop click, matching the
  shipped block.
- Behaviour change: yes, under (a) the dialog becomes `role="alertdialog"`, focus lands on Cancel,
  the backdrop no longer dismisses, the action button is destructive-styled, and the error banner
  moves out of the dialog into the header line. Under (b) only the backdrop-click dismissal changes.
- Needs human verification: yes, whether a refused rotate must stay visible inside the dialog (the
  comment at `:538-539` argues it must not be hidden behind a closed dialog); if so, path (b) is the
  one that keeps it.

### Exits-F5: The column picker is hand-rolled where the sibling uses the documented hooks, and nothing stops the table being emptied
- Severity: medium
- Status suggestion: ready-for-agent
- Evidence: `web/src/ExitTable.tsx:408-409`, `:614-621`, `:728-752`
- Reference: `web/src/SlotTable.tsx:36-37, 267-275` uses `useTableColumnSettingsState` +
  `useTableColumnSettings`, and `:669` marks the non-hideable column with `isAlwaysVisible` so its
  checkbox is disabled. `component useTableColumnSettings --dense`: "Headless column
  visibility/ordering … Provides filtered columns, toggle helpers, MultiSelector options";
  `useTableColumnSettingsState` is "renderer-agnostic, works with any column picker UI
  (MultiSelector, drag-and-drop, checkbox list, etc.)" and returns `toggleColumn`, `showAllColumns`,
  `resetToDefault` and `setActiveColumnKeys` ("keeping isAlwaysVisible columns"). The app's version
  re-implements the kept/added ordering (`:733-742`) and offers no reset and no always-visible
  column, so unchecking all ten leaves `columns` empty (`:618-620`) and the compact branch
  (`:615-617`) can do the same with three keys. The two Destinations also order the same popover
  differently (Exits: Columns, Divider, Density at `:730-765`; Slots: Density, Divider, Columns at
  `SlotTable.tsx:645-674`) and Exits alone sets `density="compact"` on the `CheckboxList` (`:744`).
- Fix: build the picker on the hooks, as Slots does, `useTableColumnSettingsState({columns:
  EXIT_COLUMNS.map(c => ({key: c.key, label: c.label, isAlwaysVisible: c.key === "address"})),
  activeColumnKeys: activeColumns, onChangeActiveColumnKeys: keys => setActiveColumns([...keys]),
  defaultColumnKeys: DEFAULT_COLUMNS})`, pass `columnState.columnSettingsConfig` to
  `useTableColumnSettings<ExitRow>` and register it in `plugins` (`:604-611`), then read
  `columnState.activeColumnKeys` in the `columns` memo and `columnState.setActiveColumnKeys` in the
  `CheckboxList`.
- Behaviour change: yes, the Exit column can no longer be hidden, a reset to the default set becomes
  available, and the popover matches Slots' order and density.
- Needs human verification: no

### Exits-F6: The active-row tint writes a private CSS variable that nothing in this table reads
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/ExitTable.tsx:191`
- Reference: `Table.doc.mjs:150-158` documents `--table-row-overlay` with `private: true`, "The row's
  current fill (its stripe, hover or selection wash), which a pinned column's cells replay over their
  opaque base." The only reader is `Table/plugins/stickyColumns/useTableStickyColumns.tsx:268-276`
  (`backgroundColor: 'var(--table-row-overlay, transparent)'`); the only other writer is the selection
  plugin (`plugins/selection/useTableSelection.tsx:358`). This table registers `sort`, `rowTestId` and
  `rowActivation` only (`:604-611`), no sticky columns, so the write has no effect. The rule is
  copied from `table-filter`, which does register a sticky plugin (`:2776-2781`) and says so in its
  comment: "Publishing the overlay is how the sticky plugin picks it up" (`:1766-1768`). The block as a
  whole is the app's only `astryx doctor --built` warning: "1 finding (Styling 1):
  `src/ExitTable.tsx:178` a `stylex.create` declaration: use a component prop or token first."
  No supported row-tint API exists in 0.7.17: `useTableRowStatus` is a per-row status **column**,
  `useTableSelection`'s wash is an inline style the doc calls "not overridable from userland"
  (`hasRowHighlight: false` exists only to turn it off), and `Table` has no row-level prop. The
  `backgroundColor` half of `activeRow` (`:190`) is the supported part, it is the plugin's own
  `xstyle` channel, and `table-filter`/`table-inbox` both paint the open row that way.
- Fix: delete `:191`. Keep `activeRow.backgroundColor` (`:190`) and `clickableRow` (`:184-186`) if
  F2's whole-row click survives; delete both if F2 moves activation into the address cell.
- Behaviour change: no
- Needs human verification: no

### Exits-F7: The page `Layout` repaints a surface `AppShell` already owns
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/ExitTable.tsx:179-183`, applied at `:996`
- Reference: `AppShell` paints its content area itself, `contentBgSurface` is
  `colorVars['--color-background-surface']` (`AppShell.tsx:451-453`) and is applied whenever the
  variant is `surface` or `elevated` (`AppShell.tsx:826-832`). The signed-in cockpit uses the default
  `variant="elevated"` with a `sideNav` and no `topNav` (`web/src/CockpitShell.tsx:152-154`), so main
  already carries that exact colour, and the unauthenticated shell asks for it by name
  (`AppShell variant="surface"`, `web/src/CockpitShell.tsx:91`). Slots, Commands and Config paint
  nothing: `SlotTable.tsx:678-681` has no `xstyle`, and neither `CommandLog.tsx` nor
  `ConfigEditor.tsx` contains a `stylex.create` (the app's only one is this file). The rule is copied
  from `table-filter:1297-1311`, whose comment explains why it is load-bearing **there**: "Layout is
  transparent by design, so without this the shell inherits whatever the host paints … Owning the
  surface makes the page legible wherever it is embedded", that template is a standalone page with
  no `AppShell` host. `height: "100%"`/`minHeight: 0` in the same rule are not template copies
  (`table-filter` uses `height: '100dvh'`) and have no `Layout` prop equivalent, so they are not in
  scope for this finding.
- Fix: delete `backgroundColor` from `pageShell` (`:182`) and let the shell's surface show through, as
  the three sibling Destinations do.
- Behaviour change: no, the colour underneath is the same token.
- Needs human verification: yes, the render pass must confirm the Exits surface is unchanged after
  the delete, and that `height`/`minHeight` are still needed (Slots renders without them).

### Exits-F8: The Inspector's `LayoutPanel` has a label but no role, so nothing announces it
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/ExitTable.tsx:968-975`
- Reference: `LayoutPanel` passes `role` and `label` to `useScrollRegionProps`, which returns
  `role: role ?? (isGroup ? 'group' : undefined)` and `aria-label: label ?? …`
  (`hooks/useScrollRegionProps.ts:50-76`), with no `role`, a non-overflowing panel is a plain `<div>`
  and its `aria-label` is announced by nothing. `table-inbox` sets it and says why: "Without a role
  the label is announced by nothing; with it the pane becomes a landmark a screen reader can jump
  straight to" (`table-inbox/page.tsx:2811-2817`, `role="complementary"`). `docs layout/side-panels`
  does not require a role in its example, so this is a template-over-doc gap, not a doc violation.
- Fix: add `role="complementary"` to the `LayoutPanel` at `:968`, keeping `label="Exit details"`.
- Behaviour change: no, visual output is unchanged; the Inspector becomes a landmark.
- Needs human verification: no

### Exits-F9: The filter `Selector`s drop the template's clear affordance and set-state fill
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/ExitTable.tsx:664-693`
- Reference: `table-filter`'s filter control is the same component with two more props:
  `hasClear` and `controlXstyle={active ? styles.filterFill : undefined}`
  (`table-filter/page.tsx:3245-3273`), and its docstring explains the pair, "unset it reads as the
  bare field name … once set it fills in and expands to the whole clause (`Status is Overdue`) with a
  clear beside it". The app keeps the clause half (`renderValue`, `:671-675`) and drops the other two:
  a set filter cannot be cleared from the trigger, only by reopening the list and choosing "All
  slots"/"All countries", and a set filter looks the same as an unset one. `component Selector --dense`
  documents `hasClear` ("with it, `value` becomes required and accepts null") and `controlXstyle`.
  The app also sets `placeholder="All slots"` where the template sets the bare field name.
- Fix: add `hasClear` to both `Selector`s, change `value` to `null` when the filter is `ALL` (the
  `?? ALL` fallbacks at `:676` and `:691` already handle the null), and set
  `controlXstyle` to a `stylex.create` fill when the filter is set, or accept the divergence and
  say so in the screen's comments.
- Behaviour change: yes, a set filter gains a clear (×) control and a filled trigger.
- Needs human verification: no

### Exits-F10: Empty states are rendered beside the table instead of through the `emptyState` prop
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/ExitTable.tsx:1047-1066`
- Reference: `component Table --dense`: `emptyState`, "Content that shows when data is an empty
  array, for example an EmptyState that says no rows match the filters", and Best Practices: "When
  filters or a search can leave no rows, set emptyState to say so and offer a way out, for example an
  EmptyState with a 'Clear filters' Button." The app renders the `Table` only when rows exist, so the
  table's own empty state is never reached. `table-page` (`:940-951`) and `table-filter` (`:4516-4518`)
  do the same, so this is template-consistent; the doc and the templates disagree.
- Fix: keep the "no exits yet" branch as is (it is about the snapshot, not the table), and for the
  filtered-empty branch pass `emptyState={<EmptyState title="No exits match these filters"
  description="…" actions={<Button label="Clear filters" … />} />}` to the `Table` at `:1068` instead
  of the ternary, or leave it, since both shipped templates do.
- Behaviour change: no
- Needs human verification: no

### Exits-F11: A dead icon import and a duplicated column-label list
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/ExitTable.tsx:43-47` (`ChevronDownIcon` at `:44`), `web/src/ExitTable.tsx:129-143`
- Reference: `ChevronDownIcon` is imported and never referenced (grep for it in the file returns only
  `:44`); `npm run lint` passes, so neither typecheck nor knip catches it. `EXIT_COLUMNS` restates the
  `header` of every column already declared in `columnsFor()` (`:259-381`), ten strings that must be
  kept in step by hand, and the order of `EXIT_COLUMNS` is what the picker shows while
  `DEFAULT_COLUMNS` (`:148-158`) is what the table shows.
- Fix: delete the `ChevronDownIcon` import; derive the picker options from the column definitions
  (`{key, label: allColumns[key].header}`) or add a comment saying the two lists are deliberate.
- Behaviour change: no
- Needs human verification: no

### Exits-F12: The nine default columns may not fit beside the open Inspector, contradicting the comment that says they do
- Severity: low
- Status suggestion: needs-info
- Evidence: `web/src/ExitTable.tsx:145-147`, `:148-158`, `:264-366`, `:417-421`
- Reference: the comment at `:145-147` says the live-data columns come first "so the status word
  stays visible beside the table even while the inspector is open". The default set is nine columns
  whose floors are `pixel(80)+pixel(96)+pixel(120)+pixel(88)+pixel(120)+pixel(80)+pixel(104)` = 688px
  fixed plus `proportional(2, {minWidth: 120})` and `proportional(1, {minWidth: 120})` = 240px, so
  `tableMinWidth` is at least 928px. `component Table --detail full` documents the consequence: "the
  Table scroll region activates when the combined floors no longer fit." The signed-in shell adds a
  300px rail (`web/src/CockpitShell.tsx:161`) and the Inspector takes 380–560px (`:417-421`), so at a
  1280px window the table has roughly 420–620px and must scroll sideways with the panel open. The
  Slots scenario asserts the equivalent fit for Slots (`scripts/cockpit-scenario.mts:1236-1246`); no
  such assertion exists for Exits.
- Fix: measure in the render pass first. If the table does overflow, either drop `verified` or `probe`
  from `DEFAULT_COLUMNS` while the Inspector is open (the Inspector already carries both at
  `:884-924`), or narrow the fixed columns.
- Behaviour change: yes if columns change, before: the row scrolls sideways with the Inspector open.
  After: fewer columns beside the panel.
- Needs human verification: yes, the rendered width of the Exits table beside the open Inspector at
  1280px and 1440px, and whether the Status column is reachable without horizontal scrolling.
- Rendered answer (1440, see `## Rendered evidence` R3): the table region is 760px with the panel
  open, Verified is sliced at the panel edge and Status and Slot are off-screen, so the comment at
  `:145-147` does not hold at 1440. 1280 was not rendered, and the scroll interaction was not
  exercised.

## Rendered evidence

Produced by the render pass (`/tmp/opencode/astryx-ui-audit/manifest.md`); this section only reads
the PNGs. App shots are `/tmp/opencode/astryx-ui-audit/shots/`, template shots are
`/tmp/opencode/astryx-ui-audit/templates/`. **`table-filter` was not rendered**, so every
"would not apply to `table-filter`" below rests on its scaffolded source
(`/tmp/opencode/astryx-templates/table-filter/page.tsx`), not on a picture.

Pixel measurements were taken from the PNGs (ink runs per row band); the two backgrounds differ
because the template render app has no `AppShell` host, see R6, so contrast is always read
against each shot's own base.

### Compared pairs

| # | App shot | Template shot | Viewport | What was compared |
|---|---|---|---|---|
| R1 | `app-exits-1440.png` | `table-page-1440.png` | 1440x900 | masthead composition, toolbar, table density, column rhythm, header affordances |
| R2 | `app-exits-1440.png` | `table-inbox-1440.png` | 1440x900 | table-as-queue vs table-as-table, open-row tint |
| R3 | `app-exit-inspector-1440.png` | `table-inbox-1440.png` | 1440x900 | panel width and geometry, pane header, table fit beside the panel |
| R4 | `app-exits-empty-1440.png`, `app-exits-filter-no-match-1440.png` | none rendered in an empty state | 1440x900 | empty and no-match states, set-filter trigger |
| R5 | `app-exits-390.png` | `table-page-390.png`, `table-inbox-390.png` | 390x844 | masthead stacking, column count at phone width |
| R6 | all app shots | all template shots | both | page surface colour (host difference) |

### R1, `app-exits-1440.png` vs `table-page-1440.png`, 1440x900

- **Masthead composition, deviation from template (`table-page`); would not apply to
  `table-filter`.** The app draws one band: `Heading level={1}` "Exits" at y≈38, then a
  filter row (two `Selector` pills at x=320-427 and x=442-577, the Summary line, and "View options"
  flush right), closed by a 1px rule at y=127. Whether that band is pinned while the table scrolls
  was not observed, no scrolled shot exists. `table-page-1440.png` instead puts the heading and
  one action ("Download PDF") in the header, then a four-column metadata grid, then a toolbar row
  inside the content, a `SegmentedControl` ("All lines / Hourly") flush left and a `TextInput`
  "Search…" flush right, with no rule under the header. `table-filter` builds the same two-row
  band the app does (heading row, then `filterBar` + a toolbar-end cluster holding the View options
  trigger, under `LayoutHeader hasDivider`), so this difference is entirely a `table-page`
  difference and is the visible half of Exits-F1.
- **No free-text filter, deviation from template (both).** Neither a search box (`table-page`'s
  `TextInput`) nor a query bar (`table-filter`'s `PowerSearch`, `page.tsx:4417`) exists on the
  screen; the only way to narrow 23 rows is the two `Selector`s. Not visible in
  `app-exits-empty-1440.png` or `app-exits-filter-no-match-1440.png` either, the no-match state
  offers only "Clear filters".
- **No per-column filter affordance, deviation from template (`table-page`); would not apply to
  `table-filter`.** `table-page-1440.png` shows a ▽ filter icon beside the sort icons on
  Description, Category and Qty; every header in `app-exits-1440.png` carries sort icons only
  (Exit ↑, Role/City/Country/Lease/Probe/Verified/Status ↑↓, Slot ↑). `table-filter` puts no
  `filter:` on its columns, so its headers look like the app's.
- **Row rules, deviation from template (`table-page` and `table-inbox`); template-faithful to
  `table-filter`.** `app-exits-1440.png` draws a 1px `--color-border`-family rule between every
  row, full-bleed from x=300 to x=1439 (measured at y=209 and y=250). `table-page-1440.png` and
  `table-inbox-1440.png` draw none: both templates pass `dividers="none"`
  (`table-page/page.tsx:959`, `table-inbox/page.tsx:2777`), and `table-page`'s own docstring argues
  for it ("No dividers on the rows … the grid stays quiet", `table-page/page.tsx:164-168`). The app
  passes `dividers="rows"` (`web/src/ExitTable.tsx:1074`), which is exactly what `table-filter`
  passes (`table-filter/page.tsx:4541`). Under Exits-F1 path (b) this rule set changes with the
  frame; under path (a) it is already correct.
- **Cell overflow, deviation from template (`table-filter`); not comparable to `table-page`.** The
  220-character address truncates to `198.51.100.4211111111111111111111…` in
  `app-exits-1440.png` (`textOverflow="truncate"`, `web/src/ExitTable.tsx:1076`). `table-filter`
  sets `textOverflow="wrap"` at the Table level (`table-filter/page.tsx:4543`), so the same row
  would run to roughly seven lines. Defensible, one row would otherwise be ~250px tall, but it
  is a real difference from the yardstick, and the truncation is what makes the row height uniform
  in `app-exits-1440.png`.
- **Column rhythm, no difference.** Both tables bleed to the content edges and re-apply a 16px
  inline inset to the first cell (`app-exits-1440.png` first ink at x=316 with the content edge at
  x=300; `table-page-1440.png` first ink at x=17 with the edge at x=0). Both put the wide
  proportional column first and the narrow fixed columns after it. The app left-aligns all nine
  columns because all nine are text; `table-page` right-aligns its numeric columns, which is a
  content difference, not a frame difference.
- **Density, excluded.** Row pitch measures 41px in `app-exits-1440.png` and 36px in
  `table-page-1440.png`; the 5px is the local `tuxpool` theme's `table-row` spacing override
  (`manifest.md`, "Theme difference to keep in mind"), so it is not reported as a deviation.

### R2, `app-exits-1440.png` vs `table-inbox-1440.png`, 1440x900

- **Table-as-table, not table-as-queue, app-intentional.** `table-inbox-1440.png` is a split pane:
  a tab strip ("Inbox 3 / Escalations 1 / Waiting / Resolved 1"), a two-column queue
  (Conversation, Received) and a permanently visible reading pane. The app keeps a nine-column
  table at full width and docks the Inspector over it. Spec decision 7 maps Exits to `table-inbox`
  only "if the Inspector is the primary reading", and this file's header already records that it is
  not (a `MetadataList` plus one action, `web/src/ExitTable.tsx:769-955`).
- **Open-row tint, deviation from template (`table-inbox`); would not apply to `table-filter`.**
  `table-inbox-1440.png`'s open row ("Priya Raman") measures (71,71,71) on an (18,18,18) base,
  `--color-accent-muted` (`table-inbox/page.tsx:590`). The app's open row measures (60,60,60) on a
  (38,38,38) base, which is exactly `--color-overlay-pressed` composited over that base
  (38 + 217 × 0.102 = 60), i.e. the same token `table-filter` uses
  (`table-filter/page.tsx:1763-1764`). The app's tint is therefore correct for `table-filter` and
  visibly weaker than `table-inbox`'s. **This also settles the visible half of Exits-F6**: the
  `backgroundColor` at `web/src/ExitTable.tsx:190` is what paints the row, and the private
  `--table-row-overlay` write at `:191` adds nothing a screenshot can see.
- **The open row is tinted with the same step as the row rules, observation, not a deviation.**
  In `app-exit-inspector-1440.png` the open row's fill and the row rules both measure (60,60,60),
  because the neutral theme's `--color-border` and `--color-overlay-pressed` are both `#ffffff1A`
  in dark mode (`web/node_modules/@astryxdesign/theme-neutral/dist/theme.css`). The open row is
  still clearly readable as a band, and `table-filter` produces the identical result, so this is a
  theme property and out of scope. It does mean the open row is one step, not two, above the grid,
  which is the visible reason `table-inbox`'s `--color-accent-muted` row reads stronger.

### R3, `app-exit-inspector-1440.png` vs `table-inbox-1440.png`, 1440x900

- **Table fit beside the panel, confirmed Exits-F12, and the code comment is wrong at 1440.**
  With the Inspector open the table region is x=300-1060 (760px) and only six of the nine default
  columns are fully visible: Exit at x=316, Role 555, City 635, Country 755, Lease 851, Probe 971.
  The Verified column's header sort icon and its status dot are sliced mid-glyph at x=1059-1060,
  and Status and Slot are entirely off-screen. With the panel closed (`app-exits-1440.png`) all nine
  fit, the last header "Slot" ending at x=1415. So the comment at `web/src/ExitTable.tsx:145-147`
  ("the status word stays visible beside the table even while the inspector is open") does not hold
  at 1440 with the default 380px panel, and would hold even less at 1280. `table-inbox-1440.png`
  avoids the problem by narrowing the table to two columns beside its pane; `table-filter` uses the
  same `end` slot as the app, so the overflow is the app's column set, not the frame's.
- **Horizontal scrolling, not captured.** No scrollbar is painted in either
  `app-exit-inspector-1440.png` or `app-exits-1440.png` (overlay scrollbars; the bottom rows of
  both shots are pure background). The overflow is proven by the sliced glyph; that the scroll
  region actually reaches those columns was not exercised.
- **Panel geometry, no difference from `table-filter`.** The panel is x=1060-1440 (380px, the
  `useResizable` default at `web/src/ExitTable.tsx:417-421`) with a 1px rule at x=1060; content
  padding is 20px (first ink at x=1081, close button at x=1398-1407); the `MetadataList` labels
  start at x=1081 and the values at x=1205, i.e. the declared 104px label column
  (`web/src/ExitTable.tsx:836`) plus the theme's 20px gap; the divider below the action block runs
  edge to edge (x=1061-1439 at y=474). The row rules stop at the panel (x=300-1060 at y=209).
- **Pane header, deviation from template (`table-inbox`); template-faithful to `table-filter`.**
  `table-inbox-1440.png`'s pane header is a four-icon action toolbar (archive, folder, trash,
  close). The app's is a single ghost close `IconButton` (`web/src/ExitTable.tsx:791-798`), which
  is what `table-filter` has (`table-filter/page.tsx:4196-4203`).
- **Panel status row, deviation from template (`table-filter`), low.** The app's row above the
  heading is a `StatusDot` plus the slot name ("slot-0", `app-exit-inspector-1440.png` at y≈158).
  `table-filter` leads the same row with a `Badge` and a second `StatusDot` before the supporting
  text (`table-filter/page.tsx:4179-4191`), so its panel header reads as a chip row and the app's
  reads as a dot and a word.
- **Panel action, deviation from template (`table-filter`), low.** The app's one action is a
  full-width `variant="secondary"` button (measured x=1081-1419, y=394-428, fill (60,60,60)),
  with a supporting caption under it. `table-filter` renders two full-width buttons side by side,
  the first with the default (primary) variant (`table-filter/page.tsx:4207-4224`). The app has
  only one action to offer, and styling the trigger secondary while the confirmation's action is
  primary (`web/src/ExitTable.tsx:1146`) is coherent, but there is no spec, glossary or comment
  citation for it, so it stays a deviation.
- **Long content in the panel, no defect.** The 220-character address wraps to eight lines in the
  `Heading level={2}` (y=180-365) and to ten lines in the `MetadataList` "Address" row
  (y=500-700); neither overflows the panel, and the Rotate button is pushed down to y≈410 rather
  than squeezed. The panel's remaining rows ("Requested" at y≈897) are below the 900px fold, which
  is the panel's own scroll, not a clipping bug.
- **"View options" trigger icon, deviation from template (`table-filter`), low.** The app's
  trigger ends in a columns icon (`ViewColumnsIcon`, `web/src/ExitTable.tsx:1019-1024`, visible at
  x≈1398 in `app-exits-1440.png`); `table-filter`'s ends in a chevron
  (`ChevronDownIcon`, `table-filter/page.tsx:4014-4022`). Same ghost `Button`, same size, different
  glyph. Neither `table-page` nor `table-inbox` has a View options trigger, so this is not
  comparable to them. The popover itself was not captured at any width.

### R4, `app-exits-empty-1440.png` and `app-exits-filter-no-match-1440.png`, 1440x900

- **Empty-state icon, deviation from template (`table-filter`); not comparable to the rendered
  templates.** Both app states render title + description with no icon
  (`web/src/ExitTable.tsx:1048-1066`). `table-filter`'s no-match `EmptyState` passes
  `icon={<Icon icon={SearchIcon} size="lg" />}` (`table-filter/page.tsx:4519`), so the template's
  state would show a large search glyph above the title where `app-exits-filter-no-match-1440.png`
  shows nothing. Neither `table-page` nor `table-inbox` was rendered in an empty state.
- **Empty-state action, deviation from template (`table-filter`), low.** The app's only action is
  a `variant="secondary"` "Clear filters" (grey fill, y≈255). `table-filter` offers two actions,
  the first with the default (primary) variant ("Clear all") and the second secondary
  ("Power search", `table-filter/page.tsx:4524-4528`).
- **Empty-state placement, no difference.** Both states are top-aligned in the content area
  (title at y≈187, about 60px below the masthead rule at y=127), which is where `table-filter`
  puts its `EmptyState` in the same `LayoutContent padding={4}` slot.
- **Set-filter trigger, confirmed Exits-F9.** In `app-exits-filter-no-match-1440.png` the set
  filter reads "Slot is slot-1" inside a pill that is pixel-for-pixel the same outlined shape and
  fill as the unset "All countries" beside it: no clear (×) control and no
  `--color-overlay-pressed` fill. `table-filter` supplies both (`hasClear` and
  `controlXstyle={active ? styles.filterFill : undefined}`, `table-filter/page.tsx:3253-3260`), so
  the difference would be plainly visible.
- **Summary line, no difference.** The count sits inline at the end of the filter row ("23 exits",
  "0 of 23 exits", "0 exits"), the same place `table-filter` puts its `{results.length} results`
  readout (`table-filter/page.tsx:3482`). The two totals ("Leased 2", "Lease errors 1") are the
  app's own content.

### R5, `app-exits-390.png` vs `table-page-390.png` and `table-inbox-390.png`, 390x844

- **Column count at phone width, no difference.** Both `app-exits-390.png` and
  `table-page-390.png` render exactly three columns with the first truncated by an ellipsis and
  nothing clipped at the right edge (rightmost ink x=365 in the app, x=373 in the template). The
  app reaches this with an explicit compact column set (`web/src/ExitTable.tsx:615-617`), the
  template by whatever its own responsive rule does; the result is the same picture.
- **Masthead stacking, deviation from template (`table-page`); would not apply to
  `table-filter`.** `app-exits-390.png` stacks heading (y≈83), the two `Selector`s side by side
  (y≈138), the Summary line, "View options" on its own line (y≈220), a rule at y≈250, then the
  table. `table-page-390.png` stacks heading + action, the metadata list, the `SegmentedControl`,
  the search box, then the table. `table-inbox-390.png` stacks heading, subtitle, the primary
  action, the tab strip, then the list, and shows no detail pane at all in its default render.
- **Summary line wrapping, not a deviation, noted.** At 390 the Summary line wraps into two rows
  ("23 exits" at y≈178, "Leased 2  Lease errors 1" at y≈205), splitting the count from its totals.
  `table-filter`'s filter row is an `HStack wrap="wrap"`, so it wraps the same way; no template
  does better at this width.
- **Row rules at 390, same as R1.** The app keeps its row rules at phone width; neither template
  has them.
- **Not captured at 390.** The Inspector as a `BottomSheet`, the open-row tint, the no-match state
  and the empty state at phone width. `manifest.md` records the exit inspector and the exit
  no-match filter as 1440-only.

### R6, page surface, all shots

- **Surface colour, rendering artefact.** Every app shot's page surface measures (38,38,38) and
  every template shot's measures (18,18,18). The token maps are identical (`manifest.md`), so this
  is the host, not the screen: the template render app has no `AppShell`, so the page falls back to
  the base background, while the signed-in cockpit uses `AppShell variant="elevated"`
  (`web/src/CockpitShell.tsx:152-154`) and Exits repaints the same token itself
  (`web/src/ExitTable.tsx:179-183`, Exits-F7). Not an Exits deviation, but it means no app shot can
  be compared to a template shot by absolute colour.

### Not captured in this pass

- `table-filter` itself, never rendered, so R1-R5's "would not apply to `table-filter`" statements
  are source readings, not observations.
- The scrolled state, so whether the masthead is genuinely pinned (Exits-F1's behaviour-change
  claim) was not observed.
- The `hasHover` wash, no shot has a pointer over a row. The measured (60,60,60) open-row tint is
  `--color-overlay-pressed`, not the hover value (`--color-overlay-hover` would composite to
  (49,49,49) on the same base), so the two are distinguishable if a hover shot is taken later.
- The "View options" popover, the rotate `Dialog`, the rotate error state, the Exits stale-feed
  banner, the `BottomSheet` Inspector at 390, and the horizontal scroll interaction.

### What the renders say about the source findings

- **Exits-F12 is confirmed and its comment is contradicted** (R3): at 1440 with the default 380px
  panel, Verified is sliced and Status and Slot are off-screen.
- **Exits-F9 is confirmed** (R4): a set filter is indistinguishable from an unset one.
- **Exits-F6 is confirmed in its visible half** (R2): the open-row tint is exactly
  `--color-overlay-pressed`, painted by `:190`; nothing in the shot needs `:191`.
- **Exits-F10 is confirmed** (R4): both empty states are rendered beside the table, so the `Table`'s
  own `emptyState` prop is never reached.
- **Exits-F1 gains two more differences to weigh** (R1): under path (b) the row rules
  (`dividers="rows"` → `"none"`) and the cell overflow (`"truncate"` → `"wrap"`) change with the
  frame, and the pinned masthead becomes a scrolling one.
- **Nothing in the renders contradicts a source finding in this file.**

## Not inspected

- **Rendered states.** The render pass has now covered the wide seeded table, the Inspector docked
  beside it with long content, both empty states, the no-match filter state and the phone width,
  see `## Rendered evidence`. Still not seen: the `BottomSheet` Inspector at a compact width, the
  rotate `Dialog`, the View options popover, the Exits stale-feed banner, the scrolled state and
  any hover state.
- **The rotate flow has no rendered evidence at all.** `scripts/cockpit-scenario.mts` never opens the
  Exits Inspector or the confirmation: it references `exit-row-*` only for text assertions (`:937-950`,
  `:1012-1013`, `:1081`), `exit-slot-filter` (`:1508-1524`, `:1897`), `exit-count` and
  `totals-leased` (`:1067-1072`, `:1142`, `:1924`). The testids `exit-inspector`, `inspector-close`,
  `rotate-<ip>`, `confirm-rotate`, `rotate-error`, `exits-empty` and `clear-exit-filters` appear in no
  script.
- **Colour modes, locales and RTL.** Dark-only is intentional and out of scope; no light-mode, locale
  or RTL check was made.
- **Tests.** `npm test` was not run. `npm run lint` (typecheck + knip) passes, and `astryx doctor`
  reports 23 pass / 0 warn; `astryx doctor --built .` reports 25 pass / 1 warn / 0 fail, the one
  warning being `src/ExitTable.tsx:178`.
- **`docs layout/responsive`** and `docs principles` were not read in full; the responsive claims here
  rest on `docs layout`, `docs layout/side-panels`, `docs layout/headers-and-footers` and
  `component BottomSheet`/`useMediaQuery` not being inspected for the compact branch.

## Top three fixes

1. **Exits-F3**, `sortable: {sortKey: "rawProbedCountry"}` at `web/src/ExitTable.tsx:319`: one line,
   fixes a sort control that silently does nothing.
2. **Exits-F5**, rebuild the column picker on `useTableColumnSettingsState` +
   `useTableColumnSettings` with `isAlwaysVisible` on the Exit column, as `web/src/SlotTable.tsx:267-275`
   already does: removes a hand-rolled state machine and stops the table being emptied.
3. **Exits-F6 + Exits-F7**, delete `web/src/ExitTable.tsx:191` (the private `--table-row-overlay`
   write) and `:182` (the duplicated surface paint): no visual change, and it leaves the app's only
   `astryx doctor --built` warning with nothing to point at but `detailPanel.minWidth: 0`, which has no
   prop equivalent.

Decisions, not fixes, and both need the user: **Exits-F1** (keep `table-filter` as Exits' template, or
rebuild to `table-page`) and **Exits-F2** (move row activation into the address cell, or keep the
template's `<tr>` plugin and accept the `component Table` contradiction).
