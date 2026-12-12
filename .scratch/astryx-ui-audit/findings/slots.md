# Slots, source audit

- Revision: `a55bc95e94ccb076f58b82237299b116af54fec3`
- Template: `table-page` + `layout/side-panels`
- Files in scope: `web/src/SlotTable.tsx`, `web/src/SlotControls.tsx`, `web/src/SlotsDestination.tsx`, `web/src/slot-table-model.ts`, `web/src/slot-controls-model.ts`, `web/src/table-view.ts`, `web/src/table-plugins.ts`
- Astryx: 0.7.17 (project CLI)

Scaffolded references read from the installed CLI: `table-page`, `table-filter`, `table-inbox`,
`incident-console` (page templates) and `AlertDialogDeleteConfirmation` (block), all written to
`/tmp/opencode/astryx-templates/`. Sibling surface read for comparison: `web/src/ExitTable.tsx`.
Shell read for the pre-snapshot state: `web/src/CockpitShell.tsx`.

## Rubric

| Category | Result | Evidence | Fix |
|---|---|---|---|
| App fit and task completion | needs work | Render: R1, R3, R4, R12, R15 (see Rendered evidence) confirm the pinned masthead, the shrunken Summary line, the missing search icon and row-level "Clear all", and the pool-wide totals beside an empty view. `web/src/SlotTable.tsx:682-743` pins the whole masthead; `web/src/table-view.ts:7-8` is byte-identical to the `table-filter` template's query, not `table-page`'s frame; `web/src/SlotTable.tsx:624-643` unmounts the Inspector when nothing is selected; `web/src/SlotTable.tsx:694` shows pool-wide totals with no partial-view signal; `web/src/SlotControls.tsx:233-346` has no keyboard submit | F2, F4, F5, F7, F9 |
| Astryx components | needs work | `web/src/SlotControls.tsx:234-345` puts a five-field form in a `Popover` with no `form`/`onEnter`; `web/src/SlotControls.tsx:416-427` uses `variant="secondary"` on a destructive trigger; `web/src/SlotTable.tsx:285-321` reaches the `<tr>` directly where `component Table` documents a `Button`/`Link` in `renderCell`. No raw HTML element, `className`, inline style or `stylex.create` exists in any of the seven files | F3, F9, F13 |
| Icons | good | `web/src/SlotTable.tsx:50` imports two `@heroicons/react` components; both render only through `Icon` (`web/src/SlotTable.tsx:510`, `:737`). No raw `<svg>` in the seven files. `component Icon --dense`: `icon` accepts `IconName \| ComponentType<SVGProps>` | none |
| Styling | needs work | Render: R8 (`app-slot-inspector-1440.png` against `app-exit-inspector-1440.png`) confirms the open row is pixel-identical to every other row while the sibling's open row is a lighter band; R5 and R6 show the table's own framing matches the scaffolded template. No inline style, `className` or `stylex.create` in the seven files. `web/src/SlotTable.tsx:285-321` returns no `xstyle`, so the active row has no token-driven state while the sibling does (`web/src/ExitTable.tsx:184-192`, `:595-597`). The literal widths are supported props, not findings: `TextInput width` (`:704`), `Selector width` (`:714`), `Popover width` (`:731`) and `useResizable` (`:205-209`) are each documented `SizeValue`/pixel props; `docs spacing` covers padding, gap and margin only | F1 |
| Layout | needs work | Render: R1 (pinned chrome measured at 167px/1440 and 365px/390, 257px and 475px with the stale banner), R10 (the content region narrows by 320px when the Inspector opens), R14 (a 4–5px ragged left edge from the theme's 20px `--spacing-4` against the table's 16px cell inset), R16 (BottomSheet at 390). `web/src/SlotTable.tsx:682-743` puts heading, stale banner, Summary line and the narrowing row in the `Layout` header slot; `web/src/SlotTable.tsx:162-189` builds the Summary line from two nested `HStack`s per metric with `type="supporting"`; `web/src/SlotTable.tsx:748` leaves `LayoutContent` unlabelled; `web/src/SlotTable.tsx:795-806` renders the `BottomSheet` outside `Layout`. The `Layout`/`LayoutHeader`/`LayoutContent`/`LayoutPanel`/`Section`/`Divider` frame itself is correct, and no `main` landmark is missing (`AppShell.tsx:1271` already renders it) | F2, F5, F6, F12 |
| Images and assets | good | No image, illustration, video, font or other asset is rendered by any of the seven files (grep for `<img`, `<svg`, `url(`, `import.*\.(png\|jpg\|svg\|woff)` returns nothing). The font stack is owned by `web/index.html` and `web/src/globals.css`, outside this screen's scope | none |
| Code health | needs work | `web/src/SlotTable.tsx:285-321` omits `rowModel: "flat"` so the table is admitted as a `custom` row model (`Table/tableIdentity.ts:77-88`), while `web/src/table-plugins.ts:15` declares it where it has no effect; `web/src/SlotTable.tsx:217` types `lastRowRef` to `HTMLTableRowElement`; `web/src/SlotTable.tsx:746-747` misattributes a comment to the template. No dead imports, no unreachable state, all public imports resolve | F10, F15 |

## Findings

### Slots-F1: The active row has no visual state and the row has no pointer affordance
- Severity: high
- Status suggestion: ready-for-agent
- Evidence: `web/src/SlotTable.tsx:285-321`
- Reference: the shipped `table-filter` template's row activation returns `xstyle: isActive ? [...props.xstyle, styles.clickableRow, styles.activeRow] : [...props.xstyle, styles.clickableRow]` (`/tmp/opencode/astryx-templates/table-filter/page.tsx:2772-2774`), where `clickableRow` is `cursor: pointer` and `activeRow` sets `backgroundColor` and `--table-row-overlay` to `colorVars['--color-overlay-pressed']` (`:1756-1769`). The app's own sibling does the same (`web/src/ExitTable.tsx:184-192`, `:595-597`). `SlotTable`'s plugin returns only `htmlProps`, so the open row is indistinguishable from every other row and nothing signals that a row is clickable.
- Fix: add a `stylex.create` block (`clickableRow: {cursor: 'pointer'}`, `activeRow: {backgroundColor: colorVars['--color-overlay-pressed'], '--table-row-overlay': colorVars['--color-overlay-pressed']}`) importing `colorVars` from `@astryxdesign/core/theme/tokens.stylex`, and return `xstyle` from `transformBodyRow` exactly as `ExitTable.tsx:595-597` does. StyleX is already compiled for this app (`web/vite.config.ts` uses `stylex.vite()`).
- Behaviour change: no
- Needs human verification: yes, confirm in the render pass that the open row is distinguishable from the hover state in the dark-only theme, and that the pressed-overlay token does not collide with `hasHover`.
- Render (R7): confirmed. In `app-slot-inspector-1440.png` every row band measures (38,38,38), the page surface; in `app-exit-inspector-1440.png` the open row is a (60,60,60) band (y=169..209) against (38,38,38) for the rest. Hover was not captured, so the second half of the question stays open.

### Slots-F2: The whole masthead is pinned in the `Layout` header slot
- Severity: high
- Status suggestion: ready-for-agent
- Evidence: `web/src/SlotTable.tsx:682-743`
- Reference: the `table-page` template states it twice: "**The masthead scrolls.** Title, actions and those facts sit in the content, not in the `Layout` header slot, with `height="fill"` the content area is the scroll container, so a slotted header stays pinned while the controls slide underneath it. A document's own title is not chrome. Keep the slot for things that stay useful mid-scroll: an app bar, a toolbar, a sticky action row." (`/tmp/opencode/astryx-templates/table-page/page.tsx:112-119`, repeated inline at `:872-879`). `docs layout/headers-and-footers` agrees for the title: "LayoutHeader in the header slot: the region title and its primary action". The app pins the `Heading level={1}`, the stale banner, the Summary line, the search `TextInput`, the runtime `Selector` and the View options `Popover`.
- Fix: move `<Heading level={1}>Slots</Heading>`, `{staleBanner}` and `<PoolSummary totals={totals} />` out of the `header` prop and into `LayoutContent` as the first `VStack gap={6}` block; leave only the narrowing row (`TextInput`, `Selector`, the slot count, the View options `Popover`) in `LayoutHeader`.
- Behaviour change: yes, before: heading, stale banner and Summary line stay pinned while the table scrolls under them; after: they scroll away with the table and only the narrowing row stays pinned.
- Needs human verification: yes, whether the shell's stale-feed banner must stay visible at all times, since it is owned by `CockpitShell` and only placed here.
- Render (R1, R14, R16): the pinned chrome measures 167px of 900 at 1440 and 365px of 844 at 390, rising to 257px and 475px with the stale banner. The scaffolded `table-filter` pins the same slot (`/tmp/opencode/astryx-templates/table-filter/page.tsx:4363-4511`), so against the template this screen actually derives from this is the template's own frame, see F4 before acting. No shot shows the table scrolled, so the pinning itself is measured, not observed.

### Slots-F3: Row activation on `<tr>` contradicts `component Table`, and the shipped `table-filter` template does the same
- Severity: high
- Status suggestion: needs-info
- Evidence: `web/src/SlotTable.tsx:285-321`
- Reference: `component Table --dense` states "Table has no onRowClick prop: to open a row, put a Link or Button in its main cell's renderCell"; `web/node_modules/@astryxdesign/core/src/Table/Table.doc.mjs:502` repeats it ("Row open/click: no row-click prop. Put a Link or Button in the main cell via renderCell. `<tr>` onClick alone is not keyboard or screen-reader reachable"), with the example "Open a row in a side panel" at `Table.doc.mjs:405-425` rendering `<Button label={user.name} variant="ghost" onClick={() => setOpenId(user.id)} />` in `renderCell`. Against that, the shipped `table-filter` template does exactly what this screen does, `tabIndex: 0`, `"aria-current"`, `onClick` with the identical `closest('input, button, a, select, textarea')` guard, `onKeyDown` for Enter/Space, under the comment "There is no first-class row activation plugin, so this reaches the `<tr>` through transformBodyRow" (`/tmp/opencode/astryx-templates/table-filter/page.tsx:2720-2776`). The installed 0.7.17 offers no row-activation API: `useTableRowExpansion.hasRowClickExpansion` is documented "pointer-only" and opens an inline panel, not an Inspector; `useClickableContainer` is pointer-only (no `tabIndex`, no key handling); `onRowFocus`/`onRowBlur` at `Table/BaseTable.tsx:354-355` are internal windowing props, not `Table` props. Consequence today: the keyboard path works, but the focused `<tr>` has no role and no accessible name, so nothing announces that it is activatable, and `aria-current` on a `<tr>` is not a row-selection state in the table pattern.
- Fix: two options, and a person must pick one. (a) Keep the template pattern and close only the announcement gap, plus F1's `xstyle`. (b) Follow the component doc: change the `slot` column's `renderCell` (`web/src/SlotTable.tsx:337-347`) to `<Button label={row.slot} variant="ghost" onClick={() => openInspector(row.slot)} />`, drop `tabIndex`, `onClick`, `onKeyDown` and `aria-current` from the plugin, and keep only the active-row `xstyle`.
- Behaviour change: yes for (b), before: the whole row is a click target and one tab stop per row, Enter/Space anywhere on the row opens the Inspector, and clicking the Run `Link` does not open it; after: only the Slot cell's `Button` is a tab stop and a click target, clicking elsewhere in the row does nothing, the Run link is unchanged, and `lastRowRef` (`web/src/SlotTable.tsx:217`) must become a button ref for the close-focus return at `:481-485`.
- Needs human verification: yes, this is a contradiction inside Astryx 0.7.17 (component doc versus shipped template). Decide (a) or (b) before any fix, and note that `renderCell` also turns table windowing off, which does not matter here because no virtualization is configured.

### Slots-F4: The Slots frame derives from `table-filter`, not the accepted `table-page`
- Severity: medium
- Status suggestion: needs-info
- Evidence: `web/src/table-view.ts:7-8`, `web/src/SlotTable.tsx:204-214`
- Reference: `web/src/table-view.ts:7-8` is byte-identical to `COMPACT_SURFACE_QUERY` in `/tmp/opencode/astryx-templates/table-filter/page.tsx:1131-1132`; `isCompactSurface` (`:2210`), `detailWidth` (`:2236-2240`), `activeJobId` (`:2231`) and the View options popover with columns and density are the same names and shapes the screen reuses. `table-filter` is "Filterable Table", token bar, saved views, column and grouping options, resizable detail pane, a different frame from `table-page`'s "block of record-level facts, narrowed three ways". The settled mapping in `.scratch/astryx-ui-audit/spec.md:31` is `table-page` + `layout/side-panels`.
- Fix: no code change is needed to record this. Either re-map the Slots Destination to `table-filter` in the spec (it matches the implemented frame, including the resizable Inspector and the columns/density View options), or restructure the screen to `table-page` (F2 plus F7).
- Behaviour change: no
- Needs human verification: yes, spec decision 7 may need revisiting before the fix pass.

### Slots-F5: The Inspector is unmounted when nothing is selected, so the content region resizes
- Severity: medium
- Status suggestion: ready-for-human
- Evidence: `web/src/SlotTable.tsx:624-643`, `web/src/SlotTable.tsx:681`
- Reference: `docs layout/side-panels`: "Render an EmptyState when nothing is selected, so the region never collapses". The `incident-console` template follows it: `<LayoutPanel width={inspectorPanel.size} padding={0} role="complementary" label="Incident details">{inspector ?? <EmptyState title="No incident selected" description="Select an incident to see details and timeline." icon={…} isCompact />}</LayoutPanel>` (`/tmp/opencode/astryx-templates/incident-console/page.tsx:664-677`).
- Fix: on a wide surface always render the `ResizeHandle` + `LayoutPanel`, and when `activeSlot === null` render `<EmptyState title="No slot selected" description="Select a slot to see its details and actions." isCompact />` in place of `detailBody`.
- Behaviour change: yes, before: the table spans the full width until a row is opened, then reflows narrower; after: the panel is always docked and the table keeps one width.
- Needs human verification: yes, whether a permanently docked empty Inspector is acceptable on this screen, since it costs 320–560px of table width on every visit.

### Slots-F6: The Summary line shrinks its text and is built from nested ad-hoc flexboxes
- Severity: medium
- Status suggestion: ready-for-agent
- Evidence: `web/src/SlotTable.tsx:162-189`
- Reference: `docs layout/structure`: "Leave body copy at its defaults; demote by weight and color, not size", "Support: step to the secondary color, not to a smaller size", "x Grey and shrink body copy, so a whole region reads as secondary metadata", and "x Flexbox soup: nested ad-hoc flexboxes instead of Grid, Layout, Section, or FormLayout". The template's own totals idiom is `TotalRow` (`/tmp/opencode/astryx-templates/table-page/page.tsx:765-789`): default-type `Text`, `color="secondary"` for muted, `weight="semibold"` for strong, `hasTabularNumbers`. The app's Summary line is 14 `Text type="supporting"` nodes inside two nested `HStack`s per metric, with a `·` glyph as the separator (`:170-173`). `MetadataList orientation="horizontal"` is not the fix: `GLOSSARY.md:192-194` defines Summary line as one line and says to avoid a "stat strip".
- Fix: drop `type="supporting"` from all fourteen `Text` nodes, keep `color="secondary"` on labels and `weight="semibold" hasTabularNumbers` on values, flatten to a single `HStack gap={3} vAlign="center" wrap="wrap"` of label/value pairs, and replace the `·` `Text` with `<Divider orientation="vertical" />` only if orphaned dividers at wrap points are acceptable, otherwise keep the glyph. Keep the `data-testid` on the value `Text`.
- Behaviour change: no
- Needs human verification: yes, confirm the wrapping still breaks between whole metrics at 768px, and that the divider or glyph does not orphan at a wrap point.

### Slots-F7: The Summary line is pool-wide and never flags a partial view
- Severity: medium
- Status suggestion: needs-info
- Evidence: `web/src/SlotTable.tsx:694`, `web/src/SlotsDestination.tsx:31`, `web/src/SlotTable.tsx:720-723`
- Reference: the `table-page` template's defining behaviour: "**Derive the summary from the rows on screen.** `visible` feeds the body and every figure under it… The failure mode this avoids is a hardcoded total that quietly disagrees with the rows above it" and "A filter that matches *something* needs the opposite treatment: the rows are fine, but every figure below them now describes a subset, so the `Banner` says so", implemented as `<Banner status="warning" title="Filtered view, these totals are partial" description={…} endContent={<Button label="Clear all filters" … />} />` (`/tmp/opencode/astryx-templates/table-page/page.tsx:89-103`, `:991-1006`). This screen renders `computeTotals(snapshot)`, pool totals that ignore `query` and `runtimeFilter`, with only a "N slots" `Text` as filter feedback.
- Fix: either mount `<Banner status="warning" title="Filtered view, these totals are partial" description={`Showing ${filtered.length} of ${rows.length} slots.`} endContent={<Button label="Clear filters" variant="secondary" onClick={…} />} />` while a filter is on and rows remain, or state in the Summary line that the figures describe the pool rather than the view.
- Behaviour change: yes if the figures are re-derived, they would start describing the filtered subset instead of the pool.
- Needs human verification: yes, decide whether pool totals should follow the filter at all; an operator may legitimately want pool-wide figures beside a narrowed table.

### Slots-F8: Transport refusals and timeouts are never announced
- Severity: medium
- Status suggestion: ready-for-agent
- Evidence: `web/src/SlotControls.tsx:75-81`, `web/src/SlotControls.tsx:84-89`, `web/src/SlotControls.tsx:101-105`
- Reference: `component Banner --dense` and `Banner/Banner.doc.mjs:21`: "Banner status controls color and icon only; it does not create a live region. Announce async outcomes from the transition handler with useAnnounce. Pass role='alert' only for an urgent message the person must act on now… Do not also announce that message with useAnnounce." `component useAnnounce --dense` covers "validation errors (WCAG 4.1.3)". The existing effect announces only when `latest`, a snapshot `CommandRecord`, changes, so a snapshot-backed refusal (`status: "failed"`) is spoken, but a request that never produced a record (`state.status === "rejected"` with `serverId === null`, or `"timed-out"`, see `web/src/request-model.ts:33-40`) reaches the operator only through a non-live `Banner` and a plain `Text`.
- Fix: in the `failedWithoutRecord` and timed-out branches call `announce(requestErrorText(state), 'assertive')` once per settled request, keeping the existing `latest` effect for snapshot records so nothing is spoken twice; do not also add `role="alert"` to the `Banner`.
- Behaviour change: no
- Needs human verification: yes, confirm no double announcement when a snapshot record arrives after a timeout, and that the per-command `announced` map at `web/src/SlotControls.tsx:57` still dedupes.

### Slots-F9: The Start form has no keyboard submit path and no adaptive presentation
- Severity: medium
- Status suggestion: ready-for-agent
- Evidence: `web/src/SlotControls.tsx:233-346`
- Reference: `component Popover --dense`, "Use it for secondary actions, inline confirmations, or supplementary information that does not warrant a full dialog", and `presentation: 'popover' | 'bottom-sheet' | 'adaptive'` where `'adaptive'` is "BottomSheet on a coarse pointer on a compact screen, popover elsewhere". `component TextInput --dense` and `component NumberInput --dense` both expose `onEnter`. The rubric keeps "a `form` that provides native submission" as a legitimate native element. Today the only submit is the `Button onClick` at `:325-332`: Enter in the Country field does nothing, and on a phone the five-field form renders in a 320px popover while the screen already knows it is on a compact surface (`web/src/SlotTable.tsx:204`).
- Fix: add `onEnter={() => void submit()}` to the Country `TextInput` and the four `NumberInput`s, or wrap the popover content in a native `<form onSubmit>` with `<Button type="submit">`; and pass `presentation="adaptive"` (or `presentation={isCompactSurface ? 'bottom-sheet' : 'popover'}`) to the `Popover`.
- Behaviour change: yes, Enter in any field submits the start request, and on a coarse-pointer phone the Start form opens as a bottom sheet instead of a popover.
- Needs human verification: yes, Enter-to-submit against `isRequired` fields with no client-side validation, and whether the sheet presentation is wanted on a phone.

### Slots-F10: `rowActivation` omits `rowModel: "flat"`, so the table is admitted as a `custom` row model
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/SlotTable.tsx:285-321`, `web/src/table-plugins.ts:15`
- Reference: `Table/types.ts:511-516`: "Declare `'flat'` when they keep one product row per data item. A body transform without a declaration makes the table's row model `custom`". `Table/tableIdentity.ts:77-88` picks the first plugin whose `rowModel !== 'flat'` and which has a body transform, so the `'flat'` declaration on `rowTestIdPlugin` has no effect while `rowActivation` omits it. Consequences: `Table/BaseTable.tsx:715-717` refuses windowing ("structural body modifiers must declare rowModel: 'flat' to admit windowing") and `BaseTable.tsx:386` marks each row context `kind: 'unknown'` instead of `'product'`. The sibling declares it (`web/src/ExitTable.tsx:565`), and the shipped `table-filter` template does not, another instance of the F3 doc/template split.
- Fix: add `rowModel: "flat"` to the `rowActivation` plugin and keep it on `rowTestIdPlugin`.
- Behaviour change: no, no virtualization is configured today; it re-enables windowing and makes the row context `kind: 'product'`.
- Needs human verification: no

### Slots-F11: The Inspector's width budget is below the documented recommendation and differs from the sibling
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/SlotTable.tsx:205-209`
- Reference: `docs layout/side-panels`: "Recommended panel width: 340–420", with the fixed example `width={380}`. The `incident-console` template uses 380/320/480 (`/tmp/opencode/astryx-templates/incident-console/page.tsx:512-516`), `table-filter` uses 380/320/560 (`:2236-2240`), and the sibling Exits uses 380/320/560 (`web/src/ExitTable.tsx:417-421`). Slots uses `defaultSize: 320, minSize: 320, maxSize: 560`, so it opens below the recommended floor and 60px narrower than the screen next to it. `docs layout` sanctions raw pixels for structural widths, so the numbers themselves are not a styling finding.
- Fix: `defaultSize: 380`, keeping `minSize: 320` and `maxSize: 560`, so Slots matches Exits and both templates.
- Behaviour change: yes, the Inspector opens 60px wider.
- Needs human verification: no

### Slots-F12: The Slots content region is unlabelled while Exits names its own
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/SlotTable.tsx:748`
- Reference: `component LayoutContent --dense`: `label` is the "Accessible label for landmark element; also names the region while it scrolls (default 'Content')". `web/src/ExitTable.tsx:1046` passes `label="Exits"`. `role="main"` is not missing: `AppShell/AppShell.tsx:1271` already renders the main landmark for the whole Cockpit.
- Fix: `<LayoutContent padding={4} label="Slots">`.
- Behaviour change: no
- Needs human verification: no

### Slots-F13: Stop's trigger is `secondary` while its confirmation is destructive, and the reason shows twice
- Severity: low
- Status suggestion: ready-for-human
- Evidence: `web/src/SlotControls.tsx:416-427`, `web/src/SlotControls.tsx:144-148`, `web/src/SlotControls.tsx:442`
- Reference: `component Button --dense`: `variant: 'primary' | 'secondary' | 'ghost' | 'destructive'` and `tooltip: string - tooltip on hover`. The `AlertDialogDeleteConfirmation` block keeps the destructive variant on the confirming action. The app confirms with `actionVariant="destructive"` but triggers with `variant="secondary"`, and the disabled reason is rendered both as `tooltip={action.reason}` and as a visible `Text` directly below the button.
- Fix: use `variant="destructive"` on the Stop trigger, or keep `secondary` deliberately; drop `tooltip` since the reason is already visible.
- Behaviour change: no
- Needs human verification: yes, whether Stop should read as destructive at the trigger, given the sibling's Rotate trigger stays `secondary`.

### Slots-F14: The pre-snapshot state is a bare `Text`, not an `EmptyState`
- Severity: low
- Status suggestion: ready-for-human
- Evidence: `web/src/CockpitShell.tsx:268-278`
- Reference: `component EmptyState --dense`: "EmptyState shows a placeholder for empty lists, zero search results, first-time setups. Always include a title and next step." `component --list` also ships `Skeleton` and `Spinner`. The state exists and is correct in kind, but it is owned by the shell rather than by the Slots Destination, and it carries no loading affordance.
- Fix: `<EmptyState title="Waiting for the first snapshot" description="The live feed has not delivered pool state yet." isCompact />`, or a `Skeleton` table region.
- Behaviour change: no
- Needs human verification: yes, `CockpitShell.tsx` belongs to the shell audit; confirm who owns the change before fixing.

### Slots-F15: A copied comment misattributes the template, and the View options trigger icon differs from the sibling
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/SlotTable.tsx:746-747`, `web/src/SlotTable.tsx:737`
- Reference: the comment says "The template's 16px gutter is deliberate: the table bleeds to the edges and re-applies this inset to its first and last cells", but `table-page` does the opposite, `<LayoutContent role="main" padding={0}>` with the padding moved to a plain `VStack` that publishes nothing (`/tmp/opencode/astryx-templates/table-page/page.tsx:864-871`, `:142-156`). The behaviour the comment describes is real, but it comes from `LayoutContent` publishing `--container-padding-inline-*` for `Table` to read, not from the template. Separately, the "View options" trigger uses `ChevronDownIcon` where the sibling uses `ViewColumnsIcon` for the same control (`web/src/ExitTable.tsx:1023`).
- Fix: reword the comment to name the mechanism (`LayoutContent` publishes `--container-padding-inline-*`; `Table` reads it to bleed and re-insets its outer cells); use the same icon as Exits for the identical control.
- Render (R12): the icon half of the fix is reversed by the render. `table-filter`'s own trigger is `Button label="View options" variant="ghost" size="sm" endContent={<Icon icon={ChevronDownIcon} size="sm"/>}` (`/tmp/opencode/astryx-templates/table-filter/page.tsx:4014-4022`), exactly what Slots renders; `app-exit-inspector-1440.png` shows Exits using a columns icon for the same control. Slots is right and the sibling is the outlier; drop that half of the fix or move it to the Exits audit.
- Behaviour change: no
- Needs human verification: no

## Rendered evidence

Produced by the separate render pass and documented in `/tmp/opencode/astryx-ui-audit/manifest.md`;
app shots are in `/tmp/opencode/astryx-ui-audit/shots/`, template shots in
`/tmp/opencode/astryx-ui-audit/templates/`. Nothing below was produced by this auditor. Pixel
measurements are from the PNGs themselves (`PIL`), at the coordinates quoted.

**Yardstick.** The screen is a scaffold of `table-filter` (F4), and `table-filter` was **not
rendered**. Template-side claims are therefore read off `table-page-1440/390.png` and
`table-inbox-1440/390.png` for general table-page framing, plus the shipped `table-filter` source
(`/tmp/opencode/astryx-templates/table-filter/page.tsx`) wherever the two rendered templates cannot
answer. Every pair below says which one it used.

**Two comparison hazards, excluded from the deviations.**

- *Surfaces.* `table-page-*` and `table-inbox-*` render on the bare page (18,18,18) because the
  template render app has no AppShell. The app's content surface is (38,38,38), which is exactly the
  content surface of `shell-side-nav-1440.png` (rail 27,27,27, content 38,38,38). The app's row
  hairlines read (60,60,60) against the templates' (42,42,42) because both are the same translucent
  border over a different surface. Absolute colours and hairline brightness are **not** compared,
  rendering artefact of the harness.
- *Density.* `--spacing-3/4` and `--size-element-sm/md/lg` are overridden by the local theme on
  `section` and `table-row` (manifest). Measured: app single-line row 40px against a `table-page`
  row pitch of 36px; app column-header row 40px against ~36px; app search and Selector 35px tall
  against `table-page`'s search at 32px. Per the brief these are theme, not deviation. One
  consequence is recorded as R14.

### Compared pairs

**R1, `app-slots-1440.png` (1440x900) vs `table-page-1440.png` (1440x900), plus `table-filter` source**
- App: heading, Summary line, search, Runtime Selector, slot count and View options sit in one
  pinned block; the header-slot hairline is at y=167, so 167px of chrome (18.6% of the 900px
  viewport) sits above the table. `table-page` has no header slot at all: heading, facts, tabs and
  search are all in the scrolling content. `table-filter` source uses the app's frame,
  `LayoutHeader hasDivider` → `Section variant="transparent" padding={4}` → `VStack gap={4}` →
  title row + filter row (`:4363-4511`).
- Classification: **deviation from the rendered `table-page`; match with `table-filter`**,
  app-intentional against the scaffolded template. F2's premise is the spec's `table-page` mapping
  (F4), not the template this screen was built from.

**R2, `app-slots-1440.png` (1440x900) vs `table-filter` source `:4389-4404`**
- The app's title row carries only `Heading level={1}`; the template's title row carries a primary
  action ("New job") at its end. In `app-slots-1440.png` the right half of the title row is empty.
- Classification: **app-intentional**, no create action exists on this screen (slots are added in
  Config, `web/src/SlotTable.tsx:749-761` points there), so there is nothing to put there. Recorded
  because the empty title row is visible.

**R3, `app-slots-1440.png` and `app-slots-390.png` (1440x900, 390x844) vs `table-page-1440.png`, plus `table-filter` source**
- App Summary line: seven label/value pairs in one row, every node `type="supporting"`; the glyph
  band measures 8px for labels **and** values, against 13px for the table's own body text. In
  `table-page-1440.png` the equivalent facts measure 10px for the label and 13px for the value, i.e.
  the value is body size. `table-filter` has no summary line at all.
- At 390 (`app-slots-390.png`) the line wraps to three rows and rows 2 and 3 begin with the `·`
  separator ("· Changes spent 8 · Allowance left 100", "· Duplicates removed 0"), the orphaned
  separator F6 asked to be verified. `table-page`'s facts are a Grid and never orphan one.
- Classification: **deviation from template** (both the rendered and the scaffolded one). Confirms
  F6, including its wrap question.

**R4, `app-slots-1440.png` (1440x900) vs `table-page-1440.png`, plus `table-filter` source `:3415-3495`**
- App filter row: `TextInput` 260×35 with **no leading icon**, `Selector` 180×35, "3 slots", and
  View options at the far right. The template's filter row leads with
  `TextInput size="sm" startIcon={SearchIcon}` and, whenever a filter is on, ends the readout with
  `• Clear all` as a Link.
- (a) No leading search icon, visible in `app-slots-1440.png` and
  `app-slots-search-no-match-1440.png`. **deviation from template.**
- (b) No row-level "Clear all" while a filter is on, visible in
  `app-slots-search-no-match-1440.png` ("0 slots", no reset next to it; the only resets are the
  input's own X, which clears the query only, and the Selector's clear). **deviation from template.**
- (c) The count text itself matches the template exactly (`Text type="supporting"
  color="secondary"`, `:3481-3483`). **no deviation.**

**R5, `app-slots-1440.png` (1440x900) vs `table-page-1440.png` and `table-inbox-1440.png` (1440x900), plus `table-filter` source**
- App: a hairline under the header slot (y=167, full 1140px content width) and a hairline between
  every row (y=208, 249, 310). `table-page` draws exactly one hairline, under the column header
  (y=320), and **no** row dividers, `dividers="none"`
  (`/tmp/opencode/astryx-templates/table-page/page.tsx:959`); `table-inbox` is also
  `dividers="none"` (`:2777`). `table-filter` source is `dividers="rows"` (`:4541`), which is what
  the app renders.
- Classification: **deviation from the rendered templates, match with the scaffolded template**,
  not a deviation against the accepted yardstick. This is the clearest render-side confirmation of
  F4.
- Column-header text measures 10px in both, body text 13px in both. **no deviation.**

**R6, `app-slots-1440.png` vs `table-page-1440.png` (1440x900)**
- Row height and column rhythm: app rows are 40px (60px for the two-line Runtime cell) against a
  36px pitch in `table-page`, theme, not reported. Column placement is the same shape in both: the
  first column takes the slack and the numeric column is flush right (app Slot x=316, Runtime 503,
  Desired 882, Bucket 1097, Allowance right-aligned to 1424; `table-page` Description 17, Category
  940, Qty 1105, Rate 1240, Amount right-aligned to 1400).
- Classification: **no deviation** (density differences are theme).

**R7, `app-slot-inspector-1440.png` (1440x900) vs `app-exit-inspector-1440.png` (1440x900) and `table-inbox-1440.png` (1440x900)**
- Slots: with `slot-0` open, every row band at x=700 measures (38,38,38), the page surface. The
  open row is pixel-identical to `slot-1` and `slot-2`; nothing marks it, and there is no pointer or
  pressed affordance anywhere in the shot.
- Control, same theme and same `Table`: in `app-exit-inspector-1440.png` the open first row is a
  (60,60,60) band at y=169..209 against (38,38,38) for every other row, the
  `--color-overlay-pressed` treatment F1 says is missing. `table-inbox-1440.png` shows the same idea
  in a template (selected conversation at (71,71,71)).
- Classification: **deviation from template (high)**. F1 confirmed. The open question in F1, is the
  pressed overlay distinguishable in the dark-only theme, is answered for the active state (38→60
  is a clear step) and stays open for hover, which no shot captures.

**R8, `app-slot-inspector-1440.png` vs `app-exit-inspector-1440.png` (1440x900), plus `table-filter` source `:2236-2240`**
- Slots Inspector: divider at x=1120, panel 1121..1440 = **319px**. Exits: divider at x=1060, panel
  **379px**. Confirms F11 by measurement. The panel framing itself matches the template: a 1px
  `LayoutPanel hasDivider` line, panel surface identical to the content surface, no visible resize
  grip (both the app and the template pass `isAlwaysVisible={false}`), and the panel's own header
  hairline at y=266 spanning the panel only.
- Classification: **deviation from template (low)**, F11 confirmed.

**R9, `app-slots-1440.png` vs `app-slot-inspector-1440.png` (1440x900)**
- With nothing selected the table spans the full 1140px content width and no panel exists; opening a
  row narrows the table to 820px. Confirms F5, the content region resizes by 320px on open.
- Classification: **deviation** from `docs layout/side-panels` ("Render an EmptyState when nothing
  is selected, so the region never collapses"); the template-side reference (`incident-console`) was
  not rendered, so that half is source-only.

**R10, `app-slot-inspector-1440.png` vs `table-inbox-1440.png` (1440x900)**
- Inspector content: status dot and label, `slot-0` title, close X, an "Actions" heading, Start and
  Stop on one row with Drain below, the disabled reason "Start: slot is already connected" under
  Start, a full-width "Rotate an exit…" button, its helper line, a hairline, then a label/value
  field list (Runtime … GitHub run). `table-inbox`'s pane is a conversation reader with a different
  content model, so no like-for-like deviation is claimed.
- Classification: **no template comparison possible**; recorded as an observation. F13's "reason
  shows twice" is half-confirmed only: the reason is visible as text, and no shot shows the tooltip.

**R11, `app-slots-search-no-match-1440.png` (1440x900) vs `table-filter` source `:4517-4532`**
- App: the whole table, column header included, is replaced by an `EmptyState`, title, description,
  one **secondary** "Clear filters" button, **no icon**, starting at y≈215 in an otherwise empty
  content area. Template: the same replace-the-table shape, but with
  `icon={<Icon icon={SearchIcon} size="lg"/>}` and two actions, the first at default (primary)
  variant.
- Classification: **deviation from template**, the missing icon and the demoted primary action are
  both visible in the app shot; the template side is source-only because `table-filter` was not
  rendered.
- The same shot confirms F7: the Summary line still reads "Exits 23 · Unique IPs 23 · Leasable 12 ·
  Connected slots 2 · …" while the count beside the filter reads "0 slots". **deviation from
  template** (the filtered-view Banner in `table-page`).

**R12, `app-slots-1440.png` (1440x900) vs `table-filter` source `:4014-4022`**
- The app's View options trigger is `Button label="View options" variant="ghost" size="sm"
  endContent={<Icon icon={ChevronDownIcon} size="sm"/>}`, the template's trigger, prop for prop.
  `app-exit-inspector-1440.png` shows the sibling using a columns icon for the same control
  (x≈1395).
- Classification: **no deviation, F15's icon half points the wrong way.** Slots matches the shipped
  template; Exits is the outlier.
- The popover content (app: 320px, Density `RadioList` + `Divider` + Columns `CheckboxList`,
  `web/src/SlotTable.tsx:645-674`; template: 660px two-pane rail with Columns / Density / Sticky /
  Grouping, `:4029-4045`) was **not captured open** in any shot → not inspected.

**R13, `app-slots-1440.png` vs `table-page-1440.png` (1440x900)**
- Left edge: heading, Summary line, search and Selector all start at x=321 (content edge 300 plus
  the theme's 20px `--spacing-4`); the table's first cell starts at x=316/317 (the table's own 16px
  inset). A 4–5px ragged left edge runs down the page. `table-page-1440.png` has one edge (heading
  18, column header 17, first cell 17).
- Classification: **not a deviation**, a consequence of the theme spacing override, and theme is
  out of scope (spec decision 9). Recorded because it is visible in every Slots shot.

**R14, `app-slots-390.png` (390x844) vs `table-page-390.png` (390x844)**
- Both drop to three columns (app Slot / Runtime / Desired; template Description / Category / Qty).
  The app keeps its row hairlines (y=365, 406, 447, 508) where the template has only the header
  hairline (y=596), same classification as R5.
- App controls at 390: search 260×35 at x=20, Selector 180×35 below it at x=20, "3 slots" to the
  Selector's right, View options on a third row; the Summary line wraps to three rows (R3). Pinned
  chrome measures 365px of 844 (43%), and 475px (56%) with the stale banner, leaving 369px of
  table. `table-page-390.png` has no pinned chrome at all.
- Classification: **deviation from the rendered template, match with `table-filter`'s frame**; the
  43–56% is the measured cost of F2 at phone width.
- The Start form at 390 was **not captured**, so F9's adaptive-presentation claim is unverified.

**R15, `app-slot-inspector-390.png` vs `table-inbox-390.png` (390x844)**
- App: a `BottomSheet` with a drag handle, the panel's own header (status, `slot-0`, close X),
  Actions (Start / Stop / Drain on one row, reason below), the field list and a "Recent commands"
  section whose body reads "No commands for this slot yet."; the app bar behind is dimmed. The sheet
  starts at y≈40 of 844. `table-inbox-390.png` renders list-only at phone width, so **no template
  counterpart for a sheet was rendered**.
- Classification: **no template comparison possible**; app-intentional (the phone Inspector has to
  be reachable, and `layout/side-panels` names a sheet on compact surfaces).

**R16, `app-stale-feed-offline-1440.png` and `app-stale-feed-offline-390.png` (1440x900, 390x844) vs `table-filter` source `:4371-4378`**
- App: an error `Banner` inside the pinned header, inset by the Section's 20px on both sides
  (x=320..1419 at 1440), 67px tall at 1440 and three lines at 390. It moves the header-slot hairline
  from y=167 to y=257 at 1440 (+90px) and from y=365 to y=475 at 390 (+110px). `table-filter` has no
  banner; its only header status affordance is a full-bleed `ProgressBar` above the Section, so
  nothing in the template is inset this way.
- Classification: **app-intentional for the content** (the Live feed banner is shell-owned and the
  glossary names it), **deviation from template for the frame** (an inset banner inside the pinned
  masthead, and +90/110px of pinned chrome).

**R17, `app-start-popover-1440.png`, `app-start-refusal-error-1440.png`, `app-start-busy-1440.png` (1440x900); no template counterpart**
- Placement: the 320px popover is anchored to Start inside the 319px panel and overhangs the table
  by ~25px (left edge x≈1095 against the panel divider at x=1120), normal popover behaviour, not a
  defect.
- Refusal (`app-start-refusal-error-1440.png`): with the error Banner the popover grows and
  repositions upward, and its top edge (y≈232) cuts through the panel title, `slot-1` is clipped
  mid-glyph and the "Actions" heading is covered. **deviation from template** (app-owned layout
  defect; the template has no comparable popover).
- Busy (`app-start-busy-1440.png`): the popover surface is **translucent**, the panel's Start / Stop
  / Drain buttons, "Rotate an exit…", "Sending Start…" and the Runtime / Waited / Desired rows are
  legible through the form fields. The same popover at the same position is fully opaque in
  `app-start-popover-1440.png` and `app-start-refusal-error-1440.png`, and
  `web/src/SlotControls.tsx:233-346` sets no opacity, so the cause is not in this screen's code.
  **Unresolved, needs a re-capture.** Probable rendering artefact (a mid-transition frame, the
  manifest says the shot was taken immediately after the click), but an Astryx loading-state
  treatment on the Popover surface cannot be ruled out from the captures.
- Also visible: while pending, the confirm button loses its label entirely (spinner only) and the
  panel's Start trigger reads "Sending Start…".

**R18, `app-slots-config-removed-1440.png` (1440x900); no template counterpart**
- One stopped runtime row survives with the pool totals at zero ("Allowance left unmetered"), so
  this is not the "No slots yet" state. The `EmptyState` at `web/src/SlotTable.tsx:749-761` remains
  **not captured**, the manifest records it as unreachable without a 30-minute TTL.

### What the renders change in the source findings

- **F1 confirmed**, with a same-theme control in the same app (R7).
- **F2 weakened**: against `table-filter` the pinned masthead is the template's own frame (R1). It
  survives only as a consequence of the spec's `table-page` mapping (F4), so re-map before fixing.
- **F4 confirmed** by three independent render facts: the pinned header (R1), `dividers="rows"`
  (R5), and the no-match `EmptyState` replacing the table (R11).
- **F5, F6 (including the orphaned separator), F7, F11 confirmed** (R9, R3, R11, R8).
- **F15's icon half is reversed** (R12): Slots matches the shipped template, Exits does not.
- **F3, F8, F9, F10, F12, F13's tooltip half and F14 remain uninspectable** in renders.

### Not captured / not inspectable from the renders

- `table-filter` itself, no render exists, so every "match with `table-filter`" above is source.
- The "No slots yet" `EmptyState`; the View options popover open; the Start form at 390; a row's
  hover state; a **scrolled** Slots table, so F2's pinning is measured as chrome height rather than
  observed as a scroll; keyboard focus on a row; anything in the accessibility tree (F3, F8, F12).

## Not inspected

- Rendered evidence: **now inspected**, see `## Rendered evidence` above (R1–R18), produced by the separate render pass in `/tmp/opencode/astryx-ui-audit/manifest.md`. Still source-only: every claim about `table-filter` (not rendered), the accessibility tree, hover and focus states, and a scrolled Slots table.
- Product checks: `npm run lint`, `npm test`, `npm run check:issues`, `npm run verify:worker`, `astryx doctor --built`, not run.
- Accessibility checks (axe or equivalent): not run. F3's screen-reader claim is read from the Astryx doc and the ARIA table pattern, not measured.
- Real data states: only the states reachable from source were read (no slots, no filter matches, pre-snapshot, stale banner, awaiting-supervisor rows). Long-content, RTL, locale and non-dark colour modes were not inspected; dark-only mode is intentional and not flagged.
- `web/src/totals.ts`, `web/src/commands.ts`, `web/src/use-request.ts`, `web/src/request-model.ts`, `web/src/validation-bounds.ts` and `web/src/CommandTimeline.tsx` were read only where they change what the Slots screen renders; they are not audited here.
- `web/src/globals.css`, `web/index.html`, `web/src/main.tsx` and `web/src/astryx-themes.ts` are out of this screen's scope (theme is out of scope per spec decision 9).

### Evidence gaps in the installed 0.7.17 CLI

- `docs layout/headers-and-footers` says "Toolbar instead of LayoutHeader when the header carries interactive controls", but `component Toolbar --dense` says "For contextual actions within content (tables, cards, panels), not page-level headers." The two contradict, so the choice of `LayoutHeader` for a control-carrying header is **not** flagged; F2 rests only on the `table-page` template's masthead rule.
- `component useMediaQuery --dense` says "Always returns false on first render for SSR compatibility", but the source uses `useSyncExternalStore` with a real `getSnapshot` (`hooks/useMediaQuery.ts:73-89`), so a client-only SPA reads the real match on first render. No first-paint flash is claimed.
- No 0.7.17 doc governs the composition of a one-line summary of aggregates. F6 therefore rests on `docs layout/structure` and the template's `TotalRow` idiom, not on a doc that names the pattern.
- `docs spacing --full` covers padding, gap and margin only, and `docs layout` says "raw px only for structural widths". The literal widths at `SlotTable.tsx:704`, `:714`, `:731` and `:205-209` are each documented component props (`SizeValue`, number = pixels) and are **not** findings; only their values are (F11).

## Top three fixes

1. **Slots-F1**, return `xstyle` (`clickableRow` + `activeRow` on `--color-overlay-pressed`) from the row plugin, matching `web/src/ExitTable.tsx:595-597` and the shipped template. Cheap, visual only, and it makes the open row findable.
2. **Slots-F2**, move the heading, stale banner and Summary line out of the `Layout` header slot into `LayoutContent`, leaving only the narrowing row pinned, as `table-page` requires. Behaviour-changing (masthead scrolls), so review it.
3. **Slots-F3**, decide between the `component Table` pattern (`Button` in the `slot` cell's `renderCell`) and the shipped `table-filter` template pattern (focusable `<tr>`), then apply it together with F10's `rowModel: "flat"`. Blocked on a human decision because Astryx 0.7.17 contradicts itself here.
