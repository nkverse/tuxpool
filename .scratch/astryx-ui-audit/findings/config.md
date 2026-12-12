# Config, source audit

- Revision: `a55bc95e94ccb076f58b82237299b116af54fec3`
- Template: `settings-sidebar`
- Files in scope: `web/src/ConfigEditor.tsx`, `web/src/ConfigDestination.tsx`, `web/src/config-editor-model.ts`, `web/src/validation-bounds.ts` (siblings read: `web/src/CockpitShell.tsx`, `web/src/SlotTable.tsx`, `web/src/table-view.ts`, `web/src/request-model.ts`, `web/src/use-request.ts`, `web/src/main.tsx`, `web/src/globals.css`, `web/index.html`, `web/src/themes/tuxpool/tuxpool.js`)
- Astryx: 0.7.17 (project CLI)

Evidence base: the installed CLI only (`npm --prefix web run astryx -- …`). Template source scaffolded with
`template settings-sidebar /tmp/opencode/astryx-templates/settings-sidebar/` and cited below as
`settings-sidebar/page.tsx:<line>`. `docs is-my-code-good --full` was read from the installed 0.7.17 CLI and agrees
with `.scratch/astryx-ui-audit/rubric.md`; the only difference is that the installed copy adds "integrations" to
*App fit* and "project checks" to *Code health*.

## Rubric

| Category | Result | Evidence | Fix |
|---|---|---|---|
| App fit and task completion | needs work | `ConfigEditor.tsx:162-181` (one Save writes every default), `:150-152` + `:110-114` (an add/remove save drops the unsaved-typing guard), `:99` + `:283-287` + `:348` (one error state shared by both sections). The shell, theme and frame do fit: `CockpitShell.tsx:152-154,322` renders the Destination inside the app's `AppShell`; the frame matches `settings-sidebar/page.tsx:316-377`. | Config-F1, Config-F2, Config-F3 |
| Astryx components | needs work | No raw `div`/`span`/`button`/`input` anywhere in `ConfigEditor.tsx:222-568`; the departures are props, not elements: `:555-563` `Link` used as the row Edit button while `:318-330` uses `Button variant="ghost"` for the row Remove, `:380-390` `NumberInput` without `min`/`max`, `:266-274` `TextInput` without `status`, `:431-437` `LayoutPanel` without `role`. `SettingsRow` (`:499-568`) has no Astryx owner in 0.7.17, the shipped template hand-composes the same shape (`settings-sidebar/page.tsx:123-197`). | Config-F4, Config-F5, Config-F7, Config-F11, Config-F13 |
| Icons | good | `ConfigEditor.tsx:24-29` imports four `@heroicons/react` components; every one is consumed through `<Icon icon={…} />` at `:232`, `:234` and `:454`. No raw `svg` element in the file. |, |
| Styling | good | `ConfigEditor.tsx:1-29` imports no StyleX, no `.css`, no `className` and no `style` prop; spacing is props (`:223` `paddingBlock={4} paddingInline={3}`, `:524`, `:544`). This is cleaner than the template, which uses inline `style` objects (`settings-sidebar/page.tsx:51-68`). |, |
| Layout | needs work | Structure matches the template frame (`ConfigEditor.tsx:408-472` vs `settings-sidebar/page.tsx:316-377`), but the responsive contract is hand-written twice: `ConfigEditor.tsx:91` `(max-width: 768px)` vs `table-view.ts:7-8`, while the theme already owns the scale (`web/src/themes/tuxpool/tuxpool.js:529-556`). `:428` `contentWidth={1200}` matches the template and contradicts `docs layout`. `:431-437` panel carries no landmark role. **Rendered:** the frame is faithful at both widths (nav pill inset 12px, content inset 17px, heading cap height 14px all equal to the template); the nav heading inset and the Inventory list inset differ, see *Rendered evidence* D1, D3. | Config-F8, Config-F10, Config-F11 |
| Images and assets | good | `ConfigEditor.tsx:1-29` and `ConfigDestination.tsx:1-8` reference no image, SVG file, font or other asset; the only fonts come from the theme (`web/src/astryx-themes.ts:11`, `web/src/globals.css:1-2`). Source-level only: asset loading from the product build path is listed under *Not inspected*. |, |
| Code health | needs work | `ConfigEditor.tsx:472-496` declares `renderRemoveDialog` after both `return`s; `:110-114` reads `config` from an effect keyed on `[configKey]`; `:174-180` passes `renderContent` without a dismiss control; `:6` imports `Heading` from `@astryxdesign/core/Heading` where siblings use `@astryxdesign/core/Text` (`SlotTable.tsx:12`, `CockpitShell.tsx:20`), both paths exist in 0.7.17. All imports resolve against the installed package exports. | Config-F9, Config-F15, Config-F17 |

## Findings

### Config-F1: A row's Save writes the whole defaults draft and can fail on a different, collapsed row
- Severity: high
- Status suggestion: ready-for-agent
- Evidence: `web/src/ConfigEditor.tsx:162-181` (`handleSave` calls `defaultsError(draft)` then `configWrite(config, draft)`), `:126-129` + `:385` (`fieldStatus` is passed only to the expanded `NumberInput`), `:349-393` (collapsed rows render label and value only)
- Reference: the shipped template's `ExpandableRow` keeps each row independent and its `onSave` only closes the row (`settings-sidebar/page.tsx:152-197`, `:516-534`). The component's own comment claims the same contract, "each row saves itself" (`ConfigEditor.tsx:81-82`), and the model doc says a refused edit "writes nothing" (`config-editor-model.ts:5-9`). `defaultsError` returns the first out-of-range field in `FIELD_ORDER` (`validation-bounds.ts:60-86`), so the message can name a field the operator is not looking at.
- Fix: either scope the write to the edited row (keep a per-field draft patch and build `ConfigWrite` from `config.defaults` plus that one field), or keep one draft and mark the offending collapsed row: render the row's `boundsError` result as a `StatusDot variant="error"` or `Text color="error"` beside the value, and name the row label in the `Banner` title at `:348`.
- Behaviour change: yes, before: expanding Country, typing a value and pressing Save can refuse with "defaults.roots must be an integer between 1 and 10" while the collapsed Roots row shows no error; after: the refusing row is marked while collapsed, or only the edited field is written.
- Needs human verification: yes, whether one shared draft is intended, given the comment at `:81-82`.

### Config-F2: A successful add or remove slot clears the unsaved-typing guard and wipes the defaults draft on the next snapshot
- Severity: high
- Status suggestion: ready-for-agent
- Evidence: `web/src/ConfigEditor.tsx:103` (`dirty` ref), `:110-114` (the effect resets the draft whenever `dirty.current` is false), `:150-152` (`persist` sets `dirty.current = false` on every accepted write), `:190-207` (`handleAdd`) and `:209-220` (`handleRemove`) both go through `persist`
- Reference: the comment at `ConfigEditor.tsx:105-106` states the intent, "An unchanged snapshot leaves unsaved typing alone", and `persist` is shared by three callers with different meanings. `configWrite` sends the whole draft (`config-editor-model.ts:39-53`), so an add also persists whatever defaults are typed but unsaved.
- Fix: move `dirty.current = false` out of `persist` (`:151`) into `handleSave` only, so an add or remove leaves the guard set; or track dirtiness per field.
- Behaviour change: yes, before: type a new Country, add a slot, and the next snapshot silently replaces the Country draft with the stored value; after: the typed value survives until Save or Cancel.
- Needs human verification: no

### Config-F3: One `validationError` state serves both sections, so a slot-name refusal shows in the Defaults panel
- Severity: high
- Status suggestion: ready-for-agent
- Evidence: `web/src/ConfigEditor.tsx:99` (single state), `:165` (set by `handleSave`), `:193` (set by `handleAdd`), `:283-287` (Inventory banner) and `:348` (Defaults banner) both read it, `:116-119` (`selectSection` does not clear it)
- Reference: `config-editor-model.ts:64-67`, refusals "use the server's wording so the operator sees one vocabulary whichever layer caught the typo"; the wording is right, the placement is not. Only one panel is mounted at a time (`:464-465`), so the state is never scoped to the panel that produced it.
- Fix: hold the message with its section (`useState<{section: SectionLabel; message: string} | null>`) and read it only in the matching panel, or clear it in `selectSection` (`:116-119`).
- Behaviour change: yes, before: a refused slot name in Inventory reappears as the Defaults banner after switching section; after: each refusal stays in its own panel.
- Needs human verification: no

### Config-F4: `NumberInput` never receives `min`/`max` from the shared bounds
- Severity: medium
- Status suggestion: ready-for-agent
- Evidence: `web/src/ConfigEditor.tsx:380-390` (no `min`, no `max`; bounds reach the field only as `description={boundsText(field)}` at `:384` and `status` at `:385`), `web/src/validation-bounds.ts:28-33` (`FIELD_BOUNDS`)
- Reference: `component NumberInput --dense`, `min`/`max` are props, "out-of-range numbers clamp", and `onEntryErrorChange` reports `outOfRange`. `validation-bounds.ts:1-9` states the bounds are "the one set" the cockpit shows and enforces; the component already has the surface for them.
- Fix: pass `min={FIELD_BOUNDS[field].min}` and `max={FIELD_BOUNDS[field].max}` on the `NumberInput` at `:380`, keeping `status` for the server's own wording.
- Behaviour change: yes, before: an out-of-range value stays in the field and is refused on Save through the banner; after: the field clamps at its own bounds and reports at the field.
- Needs human verification: yes, clamping versus refusing is a product decision; the server refuses (`validation-bounds.ts:5-8`).

### Config-F5: `useAnnounce` repeats text that a visible `Banner` or dialog description already carries
- Severity: medium
- Status suggestion: needs-info
- Evidence: `web/src/ConfigEditor.tsx:158` (save rejection), `:166` (validation), `:194` (add refusal), each announced string is also rendered by `errorBanner` at `:283-287` and `:348`, and for the remove flow inside the `AlertDialog` description at `:486-488`
- Reference: `hook useAnnounce`, "Don't: Announce content that is already visible and correctly labeled in the DOM; that doubles up for screen reader users", and "A call made outside the modal, even by the component that renders it, uses the page-body region" while a native modal hides it. `announce` is called from `persist` in the component body, so during the open remove dialog it targets the hidden page-body region.
- Fix: drop `announce` where the `Banner` or the `AlertDialog` `description` already shows the text; keep it only where nothing visible carries the outcome.
- Behaviour change: yes, screen-reader output only; before: the same sentence is spoken and read, and during the remove dialog it may not be spoken at all; after: it is read once, inside the dialog where the modal exposes it.
- Needs human verification: yes, the same pattern is an app-wide habit (`SlotControls.tsx:80`, `ExitTable.tsx:506`, `LoginScreen.tsx:40`), so this may be a documented convention rather than a defect.

### Config-F6: The save timeout is announced in different words from the ones rendered
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/ConfigEditor.tsx:154-158` ("The pool did not answer the save; try again.") versus `web/src/request-model.ts:14-15` and `:37-43` (`REQUEST_TIMED_OUT_REASON`, "The pool did not answer this request; it timed out."), rendered by `errorBanner` at `:285` and `:348`
- Reference: `config-editor-model.ts:5-9` and `validation-bounds.ts:5-8` both promise the operator one vocabulary; `persist` builds its own timeout sentence instead of reading `requestErrorText`.
- Fix: announce `requestErrorText(request.state) ?? outcome.reason` in `persist` (`:154-158`).
- Behaviour change: yes, screen-reader text matches the banner in the timeout case.
- Needs human verification: no

### Config-F7: The row Edit control is a `Link href="#"` while the row Remove control is a `Button`
- Severity: medium
- Status suggestion: needs-info
- Evidence: `web/src/ConfigEditor.tsx:555-563` (`<Link href="#" onClick={preventDefault…}>Edit</Link>`) against `:318-330` (`<Button label="Remove" variant="ghost" size="sm" … />`) in the same Destination
- Reference: the shipped template does exactly this, `settings-sidebar/page.tsx:184-191` is the same `Link href="#"` with `preventDefault`, and `:135` uses a bare `Link href="#"` for read-only row actions, so this is **not** a template violation. `component Link --dense` says "Use it for navigating between pages or to external URLs"; `component Button --dense` says "Button triggers an action when clicked". `docs principles` rule 8 and its "Hardcoded `<a>`" anti-pattern concern raw anchors, not Astryx `Link`, so no principles breach. The finding is that one screen uses two controls for the same row-level job.
- Fix: `<Button label="Edit" variant="ghost" size="sm" onClick={onEdit} data-testid={`${editTestId}-edit`} />` in `SettingsRow`, matching Remove; or keep `Link` and record the template's choice as the convention.
- Behaviour change: yes, before: role `link`, `href="#"`, Enter activates, Ctrl/middle-click can open `#`, and the control cannot be disabled while a save is pending; after: role `button`, no `href`, no navigation, and `isDisabled={isSaving}` becomes available.
- Needs human verification: yes, the spec's yardstick is the template, which ships `Link`; changing it departs from the frame the user chose.

### Config-F8: Two hand-written definitions of "narrow" while the theme already owns the breakpoint scale
- Severity: medium
- Status suggestion: needs-info
- Evidence: `web/src/ConfigEditor.tsx:91` (`useMediaQuery("(max-width: 768px)")`) against `web/src/table-view.ts:7-8` (`"(max-width: 768px), (max-width: 1024px) and (pointer: coarse) and (hover: none)"`); `web/src/CockpitShell.tsx:152-154` passes no `mobileNav` to `AppShell`
- Reference: `component AppShell --props`, `mobileNav.breakpoint` "defaults to 'md', resolves through the nearest Theme's widthBreakpoints, and switches to the wider layout at equality". `docs author-a-theme`, `widthBreakpoints` defaults are 640 / 768 / 1024 / 1280 / 1536 and "Breakpoint configuration alone emits no CSS". The project's theme keeps those and adds a rule `when {pointer: coarse, width: {below: "lg"}}` (`web/src/themes/tuxpool/tuxpool.js:529-556`), which is what `table-view.ts:8` approximates by hand. `docs layout/responsive` names `AppShell mobileNav` and `useMediaQuery` as the two mechanisms and lists "Wire a breakpoint in CSS that the contract comment never mentions" as an anti-pattern. `docs layout`, "Navigation becomes MobileNav at AppShell's mobileNav breakpoint". **Evidence gap:** 0.7.17 has no `useBreakpoint` hook and no breakpoint tokens (`search "useBreakpoint widthBreakpoints hook"` and `docs tokens --full` return none), so app code cannot read the resolved number; only the name is available through `AppShell`.
- Fix: state the contract once, add `mobileNav={{breakpoint: "md"}}` to the `AppShell` at `CockpitShell.tsx:152` and export a single narrow query from `table-view.ts` that Config also reads, or keep two queries and comment each against the theme's `md` and `below lg` names. Note the off-by-one: AppShell's `md` edge is exclusive (768px is desktop) while `(max-width: 768px)` includes 768, so at exactly 768px the rail is docked and Config shows its nav/detail switch.
- Behaviour change: no if the numbers are kept; yes if Config adopts `COMPACT_SURFACE_QUERY` (a 1024px coarse-pointer tablet would get the nav/detail switch).
- Needs human verification: yes, which width Config should switch at, and whether one query should serve the shell, the tables and Config.

### Config-F9: The save toast replaces its content with a layout that has no dismiss control
- Severity: medium
- Status suggestion: ready-for-agent
- Evidence: `web/src/ConfigEditor.tsx:174-180` (`renderContent: ({ body }) => <Text data-testid="config-saved">{body}</Text>`), against the plain `body` toasts at `:203-206` and `:216-219`
- Reference: `hook useToast`, "`renderContent`… replaces the content of the card with your own layout… **Your layout must include the control that closes the toast**", and `body: ReactNode` already accepts a node. `renderContent` is used here only to attach a `data-testid`.
- Fix: `showToast({ body: <Text data-testid="config-saved">Configuration saved</Text>, uniqueID: "config-row-save" })`, matching the other two toasts.
- Behaviour change: yes, before: the save toast auto-hides after 5s but cannot be closed by hand; after: it keeps the standard close control.
- Needs human verification: no

### Config-F10: `contentWidth={1200}` on a settings form
- Severity: low
- Status suggestion: needs-info
- Evidence: `web/src/ConfigEditor.tsx:428` (`contentWidth={1200}`), `settings-sidebar/page.tsx:333` (the template ships the same 1200)
- Reference: `docs layout`, "text, forms and lists sit in a column capped by Layout contentWidth (640 for text and forms, 960 for mixed content)"; `docs layout/scaffold`, "A short form keeps its own 640 column even inside a wide template frame". The Defaults panel is a form of five label/value rows (`:349-393`) and the Inventory panel is a list (`:297-335`). The app matches its template and contradicts the doc; the cap only bites above roughly a 1500px viewport, because the shell's SideNav takes 300 (`CockpitShell.tsx:161`).
- Fix: none while the template is the yardstick; if the doc wins, `contentWidth={960}` or `{640}`.
- Behaviour change: yes if changed, the value/Edit rows stop stretching on very wide screens.
- Needs human verification: yes, the spec's yardstick is the template, the layout doc says otherwise; the render pass should look at a viewport of 1600px or wider.

### Config-F11: The section nav panel exposes no landmark role
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/ConfigEditor.tsx:431-437` (`<LayoutPanel hasDivider padding={0} width={220} label="Configuration sections">`)
- Reference: `template LayoutSidebarLayout`, Astryx's own block for a settings page with a navigation sidebar panel uses `<LayoutPanel hasDivider role="navigation" width={150}>`; `component LayoutPanel --dense` exposes `role: AriaRole` and `label`. The `settings-sidebar` template omits the role, so this is the block and the doc against the template.
- Fix: add `role="navigation"` beside `label="Configuration sections"`.
- Behaviour change: yes, the section list becomes a navigation landmark for assistive technology.
- Needs human verification: no

### Config-F12: The nav heading is not inset the way the template frame insets it
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/ConfigEditor.tsx:224-226` (`<Heading level={2} accessibilityLevel={1}>Configuration</Heading>` with no margin) against `settings-sidebar/page.tsx:66-68` (`sideNavHeading` = `marginInline: var(--spacing-4)`) applied at `:271`
- Reference: the template's nav panel insets its list by `--spacing-3` (`page.tsx:62-65`) and its heading by a further `--spacing-4`; the app uses `paddingBlock={4} paddingInline={3}` on the wrapping `VStack` (`:223`) and no heading margin. The app's props are the better form, the template reaches for an inline `style` object, but the resulting inset may differ.
- **Settled by the render pass:** it does differ, by 15px, at both widths, `app-config-1440.png` puts "Configuration" at x=312, flush with the selected pill's left edge (x=312), while `settings-sidebar-1440.png` puts "Account settings" at x=147 against a pill at x=132; `app-config-390.png` x=20 against icons at x=33 versus `settings-sidebar-390.png` x=35 against icons at x=33. See *Rendered evidence* D1.
- Fix: add `xstyle` with `spacingVars["--spacing-4"]` on the heading (or a `paddingInlineStart={4}` wrapper), so the heading aligns with the list icons as the template does.
- Behaviour change: no
- Needs human verification: no, measured in the renders.

### Config-F13: The add-slot field never shows its own validation status
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/ConfigEditor.tsx:266-274` (`TextInput` with `description="Lowercase, for example slot-10."`, no `status`), `:190-196` (the refusal goes to `validationError`), `:283-287` (rendered as a `Banner` above the list), `web/src/config-editor-model.ts:18` (`SLOT_NAME_PATTERN`)
- Reference: `component TextInput --props`, `status: {type, message}` "applies a colored border and status icon… Error type also sets aria-invalid". The description states an example, not the rule, so the operator learns `slot-[a-z0-9-]{1,24}` only from the refusal.
- Fix: keep a `slotError` state, pass `status={slotError === null ? undefined : {type: "error", message: slotError}}` on the `TextInput` at `:266`, and make the description name the pattern; leave the `Banner` for the server's reply.
- Behaviour change: yes, the refusal appears on the field that caused it.
- Needs human verification: no

### Config-F14: `addSlot` skips the defaults check, so an out-of-range draft rides along with the add
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/config-editor-model.ts:68-98` (`addSlot` tests only the slot name, the duplicate and `MAX_SLOTS`, then returns `configWrite(config, defaults)`) against `:60-62` (`defaultsError`); `web/src/ConfigEditor.tsx:191-199` (`handleAdd` calls `addSlot` without checking `defaultsError`)
- Reference: `config-editor-model.ts:5-9`, "these checks mirror its messages so a typo is answered immediately… any edit that passes them is still validated again by `PUT /v1/config`". The server stays authoritative, so nothing invalid is stored; the client just sends a document it already knows is wrong.
- Fix: call `defaultsError(draft)` in `handleAdd` before `addSlot`, or inside `addSlot` and return the message as a refusal.
- Behaviour change: yes, the refusal names the defaults field before the round trip instead of after it.
- Needs human verification: no

### Config-F15: `renderRemoveDialog` is declared after both `return` statements
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/ConfigEditor.tsx:472` (`return` of the wide branch) followed by the declaration at `:474-496`, called at `:419` and `:470`
- Reference: it works through function hoisting; `docs is-my-code-good` asks that "no dead code or wrapper hides a finding", and a reader scanning the returns cannot see that a dialog is mounted alongside them.
- Fix: hoist `renderRemoveDialog` above the `if (isNarrow && mobileView === "nav")` return at `:408`.
- Behaviour change: no
- Needs human verification: no

### Config-F16: Directional icons drop the template's RTL mirroring
- Severity: low
- Status suggestion: needs-info
- Evidence: `web/src/ConfigEditor.tsx:234` (`ChevronRightIcon`) and `:454` (`ArrowLeftIcon`) against `settings-sidebar/page.tsx:286-287` and `:363-365` (`xstyle={rtlStyles.mirror}`)
- Reference: `docs internationalization` exists, but this app declares one locale (`web/index.html:2` `lang="en"`) and no translator, so there is no RTL to mirror for. Recorded so the render pass does not raise it as a frame difference.
- Fix: none unless the app adds a locale.
- Behaviour change: no
- Needs human verification: no

### Config-F17: `Heading` is imported from a different module than the siblings use
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/ConfigEditor.tsx:6` (`@astryxdesign/core/Heading`) against `web/src/SlotTable.tsx:12` and `web/src/CockpitShell.tsx:20` (`@astryxdesign/core/Text`)
- Reference: both paths exist in 0.7.17, `component Heading --dense` documents `@astryxdesign/core/Heading` and `component Text --dense` documents `@astryxdesign/core/Text`, and both appear in the installed package exports. No broken import.
- Fix: import `Heading` from `@astryxdesign/core/Text` with `Text` for consistency with the other Destinations.
- Behaviour change: no
- Needs human verification: no

## Not inspected

- Every rendered state: narrow (≤768px) nav and detail, wide, zero slots, save rejection, remove dialog open, and a
  viewport ≥1600px where `contentWidth={1200}` applies. No browser run in this pass.
  **Superseded by the render pass:** wide Inventory, wide Defaults, the wide slot-name refusal, and the 390 nav view
  were rendered and compared, see *Rendered evidence*. Still not captured: the 390 detail view and its back button,
  an expanded Defaults row, the remove dialog, a save rejection/toast, the zero-slot `EmptyState`, Defaults and the
  refusal at 390, and any viewport ≥1600px.
- `npm run lint` (type check plus `knip`), the product build and `astryx doctor --built`: not run, no builds allowed.
- Asset loading from the product build path (the theme's fonts, `web/src/astryx-themes.ts:11`).
- Colour modes: dark-only is intentional per the spec and was not flagged.
- Locale and RTL behaviour: the app declares `lang="en"` only; `docs internationalization` was not read in full.
- The `settings` and `settings-dialog` templates were read as skeletons only (`template settings --skeleton`,
  `template settings-dialog --skeleton`), not scaffolded; `settings` uses `LayoutPanel width={260}` for its nav.
- `Section` as the documented owner of settings groups (`docs principles` rule 3, `template SectionWithDividers`):
  the shipped `settings-sidebar` template uses a plain `VStack gap={0}` with `Heading` and `Divider`
  (`settings-sidebar/page.tsx:389-397`), which the app matches (`ConfigEditor.tsx:349-393`), so no finding was raised.

## Top three fixes

1. **Config-F1**, make a row's Save write only that row, or mark the refusing collapsed row; today a Save can
   refuse on a field the operator cannot see.
2. **Config-F2**, stop clearing `dirty.current` on an add or remove slot, so an accepted inventory change no longer
   wipes unsaved defaults typing on the next snapshot.
3. **Config-F3**, scope `validationError` to the panel that produced it, so a slot-name refusal stops appearing in
   the Defaults panel.

## Rendered evidence

Method: pixel measurement of the captured PNGs (`/tmp/opencode/astryx-ui-audit/shots/`, `/tmp/opencode/astryx-ui-audit/templates/`)
with PIL, column/row luminance scans for text extents, divider lines and background changes. No server was started, no
build run, no app file touched. "Content edge" means the left edge of the content column (the `LayoutPanel` divider on
the left). Coordinates are in screenshot pixels.

### Pairs compared

| # | App shot | Template shot | Viewport | Compared |
|---|---|---|---|---|
| P1 | `app-config-1440.png` (Inventory, 3 of 50 slots) | `settings-sidebar-1440.png` (Personal info) | 1440x900 | nav panel width/inset, heading hierarchy, content inset, row rhythm, dividers, row actions, overflow |
| P2 | `app-config-defaults-1440.png` (Defaults, all rows collapsed) | `settings-sidebar-1440.png` | 1440x900 | settings-row rhythm, label/value stack, Edit affordance, dividers, trailing divider |
| P3 | `app-config-error-1440.png` (server refusal on the slot name) | `settings-sidebar-1440.png` (no error state in the template) | 1440x900 | where the error appears, whether the field shows it, what it displaces |
| P4 | `app-config-390.png` (nav view) | `settings-sidebar-390.png` (nav view) | 390x844 | heading inset, item rows, chevrons, divider, overflow |
| P5 | `app-config-fresh-1440.png` (1 slot) | `settings-sidebar-1440.png` | 1440x900 | same frame as P1 with a shorter list (checks the list's trailing edge) |

`app-config-fresh-390.png` is byte-identical to `app-config-390.png` (md5 `b3e3f6fa…`), the 390 nav view does not show
slot data, so the fresh-pool capture adds no evidence.

### What matches the template (measured, so the findings below are not noise)

| Property | App | Template | Shots |
|---|---|---|---|
| Nav selected-item pill inset | 12px left of the panel edge, 13px right of the divider (pill x312–506, panel 300–518) | 12px / 13px (pill x132–344, panel 120–356) | P1 |
| Nav vertical rhythm | heading y22–40, first item y60–103, next item y121 | heading y22–40, first item y60–103, next item y119 | P1, P4 |
| Heading size | cap height 14px for "Configuration", "Inventory", "Defaults" | cap height 14px for "Account settings", "Personal info" | P1, P2 |
| Content inset from the divider | 17px (heading x537, divider x519) | 17px (heading x375, divider x357) | P1, P2 |
| Settings-row pitch and shape | 73px pitch, semibold label over secondary value, Edit flush right at x1423 | 73px pitch, same stack, Edit flush right at x1303 | P2 |
| Trailing divider after the last Defaults row | yes (y468, before "Last saved…") | yes (y651, before the Card) | P2 |
| 390 nav rows | icons x33, chevrons ending x352, divider y222 spanning x20–369, 47px pitch | icons x33–35, chevrons ending x352, divider y450 spanning x20–369, 46px pitch | P4 |
| 390 selected pill | none (the app disables `isSelected` when narrow, as the template does) | none | P4 |
| Overflow / truncation / bad wrap | none at 1440 or 390; longest line is the Inventory description ending x1188 inside a 1423 edge | none | P1–P5 |
| Add-slot row alignment | input x536–711 and "Add slot" x720–796 both y148–179; 9px gap | no counterpart | P1 |

### Differences

| # | Difference | Measurement | Shots | Severity | Classification |
|---|---|---|---|---|---|
| D1 | The nav heading is not inset the way the template insets it: it sits flush with the selected pill's left edge instead of aligning with the list icons | app heading x312 = pill x312; template heading x147 vs pill x132 (15px). Same at 390: app x20 vs icons x33; template x35 vs icons x33 | P1, P4 | low | **deviation from template**, settles Config-F12 |
| D2 | The nav column is pinned to 220px where the template lets the panel size to its content | app panel 300–518 (219px + divider) vs template panel 120–356 (237px, set by "Languages & currency") | P1 | low | **deviation from template**, `ConfigEditor.tsx:434` `width={220}`; the template ships no `width` (`page.tsx:337`). Not a theme effect: `tuxpool.js:467-511` overrides only `section` and `table-row` |
| D3 | The Inventory list's items are inset 8px from the content edge while its header and its dividers are not, so the slot labels jog right of the panel heading, the description and the "Current slots" header, and 8px right of the Defaults rows | item labels x544; header, description and dividers x536; Defaults row labels x536; template row labels x374 = heading x375 | P1, P5 | low | **deviation from template**, `ConfigEditor.tsx:300` `edge="padded"`; the template's rows are flush (`page.tsx:126-137`) |
| D4 | "Remove" ends 20px short of the row's right edge while "Edit" in the sibling panel is flush with it | Remove text right edge x1403 vs divider end x1423; Edit text right edge x1423; template Edit x1303 = divider end x1303 | P1 vs P2 | low | **deviation from template**, a ghost `Button` carries its own padding (`ConfigEditor.tsx:318-330`) where the template's row action is a bare `Link` (`page.tsx:135`). Consistent with Config-F7's "two controls for the same row-level job" |
| D5 | The Inventory list has no closing divider after its last row; the template closes every settings list with one | last label y318–327, no divider below it; template's last row divider y651 | P1, P5 | low | **deviation from template**, `List hasDividers` draws between items only; the template's `InfoRowItem`/`ExpandableRow` each emit a `Divider` (`page.tsx:137`, `:194`) |
| D6 | Inventory rows are single-line compact rows (37px pitch) where the template's settings rows are two-line (73px) | app labels y244 / y281 / y318 with dividers y268, y305; template pairs at y88+110, y161+183 with dividers y140, y213 | P1 | low | **deviation from template, content-driven**, a slot has no second value line, and `ConfigEditor.tsx:298` asks for `density="compact"`. No spec, glossary or comment claims this, so it is not `app-intentional`; a reviewer may accept it as content. Not a theme effect: `List` is not one of the two overridden component scopes |
| D7 | The Inventory group label is a small secondary `Text type="label"` with no divider under it, where the template's settings group headings are `Heading level={3}` + `Divider` | app "Current slots (3 of 50)" at y206–218, 10px tall, secondary colour, no rule below | P1 | low | **deviation from template**, `ConfigEditor.tsx:301-305` against `page.tsx:390-393`. Caveat: the rendered template shot is the Personal info section, which has no group headings, so the comparison is source-cited, not pixel-to-pixel |
| D8 | The add-slot field is a fixed ~176px input with the button inline, where every field in the template's settings rows spans the row's full width | input x536–711 (176px) inside an 890px content column | P1 | low | **deviation from template**, `ConfigEditor.tsx:265-282`. Context differs (an inline add control, not a row editor), so this may be accepted |
| D9 | The refusal appears as a full-width red card 17px below the add row, while the field that caused it shows no error state at all | banner y196–239, x536–1423; input border identical in the error and non-error shots (same greys, max luminance 82 in both) and the value "Slot-10" stays plain | P3 | medium | **deviation from template** (execution; the template ships no error state), confirms Config-F13 visually: the operator learns the rule only from the banner, and the banner pushes "Current slots" down by 60px (y206 → y266) |

### State bugs: what the renders actually show

- **Config-F1 (a row's Save can refuse on a different, collapsed row), not captured.** No shot shows a Defaults Save
  refusal. `app-config-defaults-1440.png` shows all five rows collapsed with no error anywhere, which is the *normal*
  state, not the bug. The refusal screenshot (P3) is an Inventory add, not a defaults save.
- **Config-F3 (a slot-name refusal reappears in the Defaults panel), not captured.** P3 shows the banner in the
  Inventory panel only; no shot switches to Defaults after a refusal, so the cross-panel leak is still unseen. The
  banner *is* correctly inside Inventory in P3, the defect is the leak on the next section switch, which was not
  photographed.
- **Where the error lands:** on the panel, below the field, at full content width, not on the row or field it belongs
  to. The add-slot `TextInput` keeps its neutral border (`app-config-error-1440.png` vs `app-config-1440.png`,
  pixel-identical border), so Config-F13's "the field never shows its own validation status" is confirmed by render,
  not just by source.

### Render artefacts (not findings)

| # | Observation | Why it is an artefact |
|---|---|---|
| A1 | The app's Config area is `#262626` with a `#1b1b1b` rail; the template page is `#121212` throughout | The template was rendered standalone (`template-app/src/main.tsx` wraps `page.tsx` in `Theme` only, no `AppShell`). `shell-side-nav-1440.png` shows the same 27/38 pair as the app, so the surface comes from the shell, not from Config. Colour tokens are identical per the manifest |
| A2 | The panel divider is `#3c3c3c` in the app and `#2a2a2a` in the template | Same border token composited over the two different backgrounds in A1 (contrast 22 vs 24) |
| A3 | At 390 the app's Config nav sits below a "Tuxpool ☰" top bar; the template has none | The shell's mobile header. Config itself starts at y78; the template's page starts at y30 |
| A4 | The template's 1440 shot has ~120px gutters left and right; the app has none | `contentWidth={1200}` centres in a 1440 viewport, but the app's 300px rail leaves 1140px, so the cap never bites at this width. This is why Config-F10 still needs a ≥1600px render |
| A5 | `app-config-fresh-390.png` duplicates `app-config-390.png` | Byte-identical; the 390 nav view shows no slot data |

### Still not captured

- 390 detail view and its `Toolbar` back button (neither app nor template, both 390 shots are the nav view), so the
  nav/detail switch and the back affordance are **not inspected**.
- An expanded Defaults row (edit-in-place affordance beyond the collapsed `Edit` link).
- The remove-slot `AlertDialog`, a save rejection, the save toast, the zero-slot `EmptyState`.
- Defaults and the refusal at 390 (1440-only per the manifest).
- Any viewport ≥1600px (Config-F10).
