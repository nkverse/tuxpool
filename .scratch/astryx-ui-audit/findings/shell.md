# Cockpit shell, source audit

- Revision: `a55bc95e94ccb076f58b82237299b116af54fec3`
- Template: `shell-side-nav`
- Files in scope: `web/src/CockpitShell.tsx`, `web/src/App.tsx`, `web/src/main.tsx`, `web/index.html`, `web/src/globals.css`, `web/src/astryx-themes.ts`
- Astryx: 0.7.17 (project CLI)

Evidence read from the installed CLI only: `component AppShell|SideNav|SideNavItem|SideNavSection|SideNavHeading|Banner|EmptyState|Icon|NavIcon|Badge|StatusDot|Layout|LayoutContent|Section|Tooltip|VStack|Center|Spinner|Theme --dense|--detail full|--props`, `hook useAnnounce`, `docs is-my-code-good --full`, `docs layout --full`, `docs layout/responsive --full`, `docs icons`, `docs spacing --full`, `docs styling-overview --full`, `docs use-a-theme --full`, `template shell-side-nav --skeleton` plus its scaffolded source, `template shell-nav --skeleton`, `template login-card --skeleton`, `template AppShellContentOnly|AppShellSideNavOnly|AppShellWithBanner|AppShellShowcase`, `theme list`, `doctor`. The installed `docs is-my-code-good` text matches `.scratch/astryx-ui-audit/rubric.md`; no evidence gap on the rubric itself.

## Rubric

| Category | Result | Evidence | Fix |
|---|---|---|---|
| App fit and task completion | needs work | Frame matches `shell-side-nav`: `CockpitShell.tsx:152-267` against the scaffolded `page.tsx:188-235` (AppShell `contentPadding={0}`, SideNav header/footer/sections, `resizable={{defaultWidth:300,minWidth:220,maxWidth:420}}`). But the cockpit-wide stale notice reaches only three of four Destinations and never the pre-first-snapshot state (`CockpitShell.tsx:268`, `:322`, `ConfigDestination` takes no `staleBanner`), and both loading states are a bare `Text` (`:94`, `:274`). Rendered: `app-stale-feed-offline-1440.png` puts the notice inside the Slots content column (x 320–1419, below the h1, never above the rail) and `app-waiting-first-snapshot-1440.png` shows no notice at all while the rail reads "Reconnecting…", both confirm Shell-F1. The frame itself matches the template exactly (rail 300px, item pitch 34px, selected pill 283×32, see Rendered evidence). | Shell-F1, Shell-F3. |
| Astryx components | needs work | Every JSX opening tag in `CockpitShell.tsx:79-326` and `App.tsx:89-100` is an Astryx component; the only raw element is the mount point `web/index.html:10`. Departures: the collapsed-rail footer rebuilds a status row by hand (`:170-196`) where the template uses `SideNavItem endContent={<StatusDot/>}` (`page.tsx:148-152`), and both loading states use `Text` where `Spinner` and `Center` exist. Rendered: `app-slots-1440.png` shows the hand-built status block 6px right of the item icon column (dot at x 23, item icons at x 17, "Log out" icon at x 19) and `app-shell-rail-collapsed-1440.png` shows the collapsed branch as a bare 8px dot at x 8–15 while the icon column is centred at x 23.5. | Shell-F3, Shell-F4. |
| Icons | good | All five `@heroicons/react` imports (`CockpitShell.tsx:23-29`) go into Astryx icon surfaces: `NavIcon icon={<Icon icon={ServerStackIcon} size="sm" />}` (`:165`) and `icon={…}` on `SideNavItem` (`:191`, `:222`, `:235`, `:243`, `:252`, `:260`). Same shape as the template (`page.tsx:197`, `:203`) and `docs icons` "Custom Icons". No raw SVG, no library component rendered directly. Rendered: `app-slots-1440.png` vs `shell-side-nav-1440.png`, rail icons land on identical pixels (both (17,99)–(30,112) for the second item) and the collapsed rail keeps the same icon column (`app-shell-rail-collapsed-1440.png`). | none. |
| Styling | good | No `stylex.create`, `className`, `style={{…}}` or hardcoded hex/px in `CockpitShell.tsx`, `App.tsx`, `main.tsx`; every gap and padding is an on-scale prop (`:92`, `:153`, `:161`, `:171`, `:198-201`, `:272`). `globals.css:1-2` is exactly the plain-CSS import pair from `docs styling-overview`. `astryx-themes.ts` is the CLI-generated module and `doctor` reports `theme-module`, `theme-stylesheet-imports`, `theme-fonts` all ok. | none. |
| Layout | needs work | `AppShell` owns the frame and `SideNav` the rail, as `docs layout` "Scaffold" and the template prescribe. Departures: the stale `Banner` sits inside each Destination's `LayoutHeader` instead of AppShell's `banner` region (`CockpitShell.tsx:104-125` vs `AppShell --props` `banner`); the unauthenticated column is centred with `VStack width="100%" height="100%" hAlign="center"` (`:92`) and the waiting state with `Layout`+`Section padding={0}` (`:269-278`) where `Center` is the documented root for loading screens. Rendered: `app-stale-feed-offline-390.png` keeps the notice inside the page gutter (x 20–369, y 120–210) at phone width too, so the placement is the same at both widths; `app-waiting-first-snapshot-1440.png` / `-390.png` show the waiting text flush to the content edge (x 302 of a 300px rail; x 0 at 390) because the `Section padding={0}` wrapper escapes `LayoutContent padding={6}`, see Shell-F3 and Rendered evidence D1. | Shell-F1, Shell-F3, Shell-F4. |
| Images and assets | needs work | No images in scope; fonts load through the theme's `fonts.css` imports (`astryx-themes.ts:8`, `:11`), and `doctor` passes `theme-fonts`. `web/index.html:1-13` declares no `<link rel="icon">` and the project has no `web/public` directory, so the browser's `/favicon.ico` request has nothing to resolve to; `web/index.html:5` omits `viewport-fit=cover`. Asset loading itself was not rendered. Rendered: `app-slots-390.png` and `shell-side-nav-390.png` both show AppShell's phone top bar (y 0–48, logo at (8,8)–(39,39), hamburger at (360,18)–(371,29)), so the `viewport-fit=cover` opt-in in Shell-F7 would have a visible effect; no console capture exists for the favicon 404 in Shell-F8. | Shell-F7, Shell-F8. |
| Code health | needs work | Imports resolve (`Theme` + `mode` documented in `docs use-a-theme`; `useAnnounce` in `hook useAnnounce`; `doctor` reports `core-stylesheets`, `version-alignment`, `themes` ok). Dead branch in `StaleFeedBanner` (`:116-120` unreachable behind the `snapshot === null` gate at `:268` and `use-live-feed.ts:28-30`), a no-op `Section variant="transparent" padding={0}` wrapper (`:273`), a redundant `as HTMLElement` after the null check (`main.tsx:13`, `:29`), mixed import extensions (`:36` `"./feed"` vs `:37` `"./slot-table-model.ts"`), and `doctor` leaves `core-props` and `button-actions` unchecked. Rendered correction: the `Section padding={0}` at `:273` is **not** a no-op, every Section escapes its parent's container padding with negative margins (`Section.tsx:66-77`, applied unconditionally at `Section.tsx:273`), so it cancels `LayoutContent padding={6}`; `app-waiting-first-snapshot-1440.png` / `-390.png` show the text flush to the content edge as a result. | Shell-F6. |

## Findings

### Shell-F1: The stale-feed notice is not in AppShell's `banner` slot, so Config and the pre-snapshot state never show it
- Severity: high
- Status suggestion: ready-for-agent
- Evidence: `web/src/CockpitShell.tsx:104-125` (the banner), `:268` (pre-first-snapshot branch renders no banner), `:282-289`, `:300-307`, `:312-319` (banner threaded into three Destinations), `:322` (`<ConfigDestination snapshot={snapshot} />`, no `staleBanner`)
- Reference: `component AppShell --props`, "banner: Banner slot for system-wide announcements, placed above the topNav"; `component AppShell --detail full` anatomy, "Banner | No | The banner slot, for system-wide announcements. Renders above the top nav, inside the banner landmark." `template AppShellWithBanner` puts a `Banner container="section"` in exactly that slot. `component Banner --detail full`, "Use the card container inside page content and the section container for full-width messages that span the entire page." `component AppShell --detail full`, "Don't nest one AppShell inside another". Confirmed in `web/node_modules/@astryxdesign/core/src/AppShell/AppShell.tsx:965-994`: the slot renders inside a `role="banner"` header region above the nav and content, and renders with a `sideNav` and no `topNav`.
- Fix: render the notice once as `<AppShell contentPadding={0} banner={isStale ? <StaleFeedBanner status={status} lastSnapshotAt={lastSnapshotAt} /> : undefined} sideNav={…}>` in `SignedInCockpit` (`CockpitShell.tsx:151-324`) and delete the `staleBanner` prop from `SlotsDestination.tsx:12,19,32`, `ExitsDestination.tsx:13,19,25`, `CommandsDestination.tsx:11,16,18`, `SlotTable.tsx:83,200,692`, `ExitTable.tsx:391,402,1008`, `CommandLog.tsx:23,54`. Keep `container="section"`, it is correct for the shell slot and wrong for the in-page placement it has today.
- Behaviour change: yes, before: the notice appears under the page heading on Slots, Exits and Commands only, and never on Config or while waiting for the first snapshot; after: it appears once, full width, above the rail on every Destination and during the wait.
- Needs human verification: yes, rendered placement at wide and narrow widths (the slot sits above the rail, so the rail's top and the notice share the header region), and that the Destinations' header spacing still reads correctly once the prop is gone.

### Shell-F2: The unauthenticated state renders two `main` landmarks
- Severity: high
- Status suggestion: ready-for-agent
- Evidence: `web/src/CockpitShell.tsx:91-99` wraps `LoginScreen` in `AppShell`; `web/src/LoginScreen.tsx:69-74` renders `<Center role="main" …>`
- Reference: `component AppShell --detail full`, Don't, "Add your own skip link or `<main>` element. AppShell already renders both, and a second main landmark makes the first ambiguous." Confirmed in source: `AppShell.tsx:1279` renders its content as `<LayoutContent role="main" …>`; `Center.tsx:233-236` spreads `...props` onto its root `div`, so `role="main"` lands. `template AppShellContentOnly` is the sanctioned shell for auth screens ("Minimal shell with no navigation, useful for full-bleed pages, auth screens, or embedded views") and passes no `role`.
- Fix: drop `role="main"` from `Center` in `LoginScreen.tsx:70`, keeping the `AppShell` wrapper. (Alternative, if the shell should own less: drop the `AppShell` at `CockpitShell.tsx:91-99` and let `Center role="main"` be the only landmark, but then the login screen loses AppShell's skip link.)
- Behaviour change: no visually; yes for assistive technology, before: two `main` landmarks in the signed-out and session-checking states; after: one.
- Needs human verification: no.

### Shell-F3: The two loading states are bare `Text`, not an Astryx loading surface
- Severity: medium
- Status suggestion: ready-for-agent
- Evidence: `web/src/CockpitShell.tsx:93-95` ("Checking session…"), `:268-278` ("Waiting for the first snapshot…", wrapped in `Layout` → `LayoutContent padding={6}` → `Section variant="transparent" padding={0}`)
- Reference: `component Spinner --detail full`, "An animated loading indicator for processes with unknown duration, such as data fetching"; "Provide a meaningful label to describe what is loading for screen reader users"; "Don't stack multiple spinners in the same view; use one to represent the overall loading state." `component Center --dense`, "Use for empty states, loading screens, login forms." `component AppShell --detail full`, "Start the page heading inside children… the first heading in the content area is the page h1" (neither loading state has one). `component EmptyState` is the wrong owner here: it is for "empty lists, zero search results", not for a pending fetch. `hook useAnnounce`, "Use it for state that is only conveyed visually… loading and saved confirmations (WCAG 4.1.3 Status Messages)"; the app already imports it at `App.tsx:5` but never announces either transition.
- Fix: `CockpitShell.tsx:93-95` → `<Center><Spinner label="Checking session…" aria-label="Checking session" /></Center>`; `CockpitShell.tsx:268-278` → `<Center><Spinner label="Waiting for the first snapshot…" aria-label="Waiting for the first snapshot" /></Center>`, dropping the `Layout`/`LayoutContent`/`Section` chain (the `Section padding={0}` is a no-op wrapper). Announce the transition into the waiting state from `useLiveFeed`'s caller with `useAnnounce("Waiting for the first snapshot")`.
- Behaviour change: yes, before: a line of supporting text with no loading affordance and no announcement; after: a spinner with a visible label, centred, announced once.
- Needs human verification: yes, whether the operator should instead see a `Skeleton` shaped like the slot table (the table's dimensions are known, and `Spinner` docs send known-dimension content to `Skeleton`); that is a design call, and the shell cannot know the Destination's shape.

### Shell-F4: The collapsed-rail footer duplicates the expanded footer by hand and disagrees with the mobile drawer
- Severity: medium
- Status suggestion: ready-for-human
- Evidence: `web/src/CockpitShell.tsx:170-196` (collapsed branch: `Tooltip` + `StatusDot` + two `VisuallyHidden` + `SideNavItem`), `:197-229` (expanded branch: `Section` + `HStack` + `StatusDot` + two `Text` + `SideNavItem`), `:147` (`isRailCollapsed` state), `:176`/`:181`/`:187` (the same status string three times: tooltip content, `StatusDot label`, `VisuallyHidden`)
- Reference: the scaffolded `shell-side-nav` expresses rail status as `SideNavItem endContent={<StatusDot variant={status} label={statusLabel} />}` (`page.tsx:148-152`), which `SideNav` collapses natively. `component SideNavItem --props`, `endContent`: "Passive right-side content only (badges, counts)". `component SideNav --detail full`, "Keep item labels short; they name icon-only items unless a meaningful aria-label supplies more context." `component StatusDot --detail full`, `label` is "Accessible label surfaced via aria-label"; `tooltip`: "Tooltip text shown on hover to explain the status meaning". `hook useAnnounce`, Don't, "Announce content that is already visible and correctly labeled in the DOM; that doubles up for screen reader users." Drawer behaviour, from source: `AppShell.tsx:1428-1431` renders the rail below the breakpoint as `SideNavRenderContext value="drawer"`, and `SideNav.tsx:888-912` returns early from that branch before the `SideNavCollapseContext` provider at `SideNav.tsx:1060`, so `useSideNavCollapse()` falls back to `{isCollapsed: false}` (`SideNavCollapseContext.ts:56-64`), the drawer renders items expanded while the app's own `isRailCollapsed` branch still renders the collapsed footer.
- Fix: render one footer that does not branch on `isRailCollapsed`: a `SideNavItem label={`Live feed ${FEED_LABEL[status]}`} endContent={<StatusDot variant={FEED_DOT[status]} label={`Live feed ${FEED_LABEL[status]}`} isPulsing={…} />}`, then the existing "Log out" item. Delete the `Tooltip`, both `VisuallyHidden` nodes and the `Section`/`HStack`/`Text` block. `lastSnapshotText` then needs a home, either the `description` of the shell-slot banner (Shell-F1) or an expanded-only `Text type="supporting"` inside the `SideNavSection`.
- Behaviour change: yes, before: the collapsed rail shows a bare dot with a hover tooltip and a hidden duplicate announcement, and the mobile drawer can show expanded items beside a collapsed footer; after: one status row that `SideNav` collapses itself, identical in the drawer.
- Needs human verification: yes, the rendered collapsed rail and the mobile drawer (below AppShell's default `md` breakpoint) after the change, and where the last-snapshot text should live.

### Shell-F5: `variant="surface"` on the unauthenticated AppShell is an unexplained deviation from the authenticated one
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/CockpitShell.tsx:91` (`<AppShell variant="surface" contentPadding={6}>`) against `:152-153` (the authenticated shell passes no `variant`, so it takes the default `elevated`)
- Reference: no shipped AppShell usage sets `variant`, `template AppShellContentOnly`, `AppShellSideNavOnly`, `AppShellWithBanner`, `AppShellShowcase` and the scaffolded `shell-side-nav` all take the default. Source shows the choice changes nothing visible here: `AppShell.tsx:826-833` gives the content area `contentBgSurface` for both `surface` and `elevated` (`elevated` only goes transparent when a `topNav` and a `sideNav` are both present, which this app never has), and `AppShell.tsx:1372-1381` sets only the shell root background, which `main` covers.
- Fix: drop `variant="surface"` at `CockpitShell.tsx:91` so both shells take the documented default, or set the same explicit `variant` on both.
- Behaviour change: no, the content surface is `--color-background-surface` either way.
- Needs human verification: yes, confirm in a render that no root-background sliver shows around the login column at any width.

### Shell-F6: `StaleFeedBanner`'s "no snapshot yet" branch is unreachable
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/CockpitShell.tsx:116-120` (the `lastSnapshotAt === null` description) behind the `snapshot === null` gate at `:268`; `web/src/use-live-feed.ts:28-30` sets `snapshot` and `lastSnapshotAt` together in one `setState`, and `onStatus` (`:31-35`) spreads the current state, so `lastSnapshotAt` is null only while `snapshot` is null
- Reference: `docs is-my-code-good` Code health, "no dead code or wrapper hides a finding".
- Fix: delete the `lastSnapshotAt === null` branch and the `lastSnapshotAt` prop once Shell-F1 moves the banner into the AppShell slot (there it does render while `snapshot === null`, so the branch becomes reachable and should stay).
- Behaviour change: no.
- Needs human verification: no.

### Shell-F7: `index.html` omits the phone full-screen opt-in AppShell documents
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/index.html:5`, `<meta name="viewport" content="width=device-width, initial-scale=1.0" />`
- Reference: `component AppShell --detail full`, Do, "On phones, opt the page into the full screen with `viewport-fit=cover` in the viewport meta tag (`width=device-width, initial-scale=1, viewport-fit=cover`). AppShell then extends its header under the status bar and out to the screen sides, and keeps the header's items and the end of the content inside the device's safe area… A shell with no header region or phone top bar keeps no top inset; keep top padding there."
- Fix: `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />`.
- Behaviour change: yes on phones, if a header region or phone top bar renders, the header extends under the status bar. The authenticated shell has no `topNav`, so the effect depends on whether AppShell draws a phone bar for the drawer toggle.
- Needs human verification: yes, the rendered phone width, to see whether a top bar exists and whether content needs top padding.

### Shell-F8: No favicon is declared or shipped
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/index.html:1-13` has no `<link rel="icon">`; the project has no `web/public` directory
- Reference: `docs is-my-code-good` Images and assets, "Every image, font and other asset is intentional, accessible, stable and working from the product build path."
- Fix: add an icon asset under `web/public/` and `<link rel="icon" href="/favicon.svg" type="image/svg+xml" />` in `web/index.html`.
- Behaviour change: yes, the tab shows the app's mark instead of the browser default, and the browser stops requesting a `/favicon.ico` that the build does not serve.
- Needs human verification: yes, whether a 404 actually appears in the console today; that needs a render.

### Shell-F9: Destinations are not URL-addressable
- Severity: low
- Status suggestion: needs-info
- Evidence: `web/src/CockpitShell.tsx:42-43` ("In-memory views; there is deliberately no router and no history"), `:146` (`useState<View>("slots")`), `:233-264` (every `SideNavItem` uses `onClick`, none uses `href`)
- Reference: `component SideNavItem --props` provides `href`; the scaffolded `shell-side-nav` gives every item `href` (`page.tsx:150`, `:203-204`, `:208-210`). `component SideNav --detail full`, `isSelected` "sets aria-current='page'", which the app does use (`:236`, `:244`, `:253`, `:261`).
- Fix: if the operator needs to deep-link or use Back, give each `SideNavItem` an `href` and read the Destination from the URL; if not, keep the in-memory views and say so in `web/AGENTS.md` so it reads as a documented convention rather than a local comment.
- Behaviour change: yes if `href` is adopted, the URL changes and Back/Forward work.
- Needs human verification: yes, whether the product wants URL-addressable Destinations; the source comment shows intent, not a decision record.

## Not inspected

Rendered evidence now exists for the shell (see **Rendered evidence** below); the
items here are what the render pass still did not cover.

- Template-side counterparts that were not rendered: the template's **collapsed** rail,
  its **open mobile drawer**, a **rail-less shell** (`AppShellContentOnly`, the shape the
  signed-out and session-checking states use) and the **shell `banner` slot**
  (`AppShellWithBanner`). Comparisons against those are marked `not captured`, not passed.
- The stale notice on Exits, Commands and Config. Only Slots was captured with a stale
  feed (`app-stale-feed-offline-1440.png`, `-390.png`), so "Config never shows it" is still
  source-only (`CockpitShell.tsx:322`).
- "Reconnecting…" **with a snapshot on screen** (manifest: not captured). The pre-snapshot
  reconnecting state is captured (`app-waiting-first-snapshot-*.png`); the offline variant
  with data is (`app-stale-feed-offline-*.png`).
- The collapsed-rail tooltip content and the rail's resize handle, both are hover-only and
  invisible in a static screenshot.
- Whether the missing favicon produces a console 404 (Shell-F8): no console capture was
  taken. Shell-F7's open question is answered by the render (a phone top bar exists).
- Widths other than 1440×900 and 390×844, colour modes other than dark (intentional),
  locales and RTL.
- `astryx doctor --built .`, `tsc --noEmit`, `npm test`, and any accessibility check.
  `astryx doctor` (source mode) was run and passed every check it could make; it reported
  `core-props` and `button-actions` as not checked.
- `LoginScreen.tsx`, the Destinations and the tables, except where the shell's composition
  reaches into them (Shell-F1, Shell-F2).

## Top three fixes

1. Shell-F1, move the stale-feed `Banner` into AppShell's `banner` slot and delete the `staleBanner` prop from every Destination, so Config and the pre-first-snapshot state show it too.
2. Shell-F2, drop `role="main"` from `Center` in `LoginScreen.tsx:70`; AppShell already renders `main`.
3. Shell-F3, replace both bare `Text` loading states with `Center` + `Spinner`, and announce the transition with `useAnnounce`.

## Rendered evidence

Render pass: `/tmp/opencode/astryx-ui-audit/manifest.md` (how each shot was produced,
fixtures, and the theme note). App shots are in `shots/`, template shots in `templates/`.
Both sides render Astryx 0.7.17 in dark mode; the app's `tuxpool` theme matches `neutral`
on every colour token and differs only in `section` / `table-row` spacing and element
sizes, so density inside Sections and table rows is **not** reported below.

Every measurement is a pixel bounding box in the named screenshot at 1× (x0,y0)–(x1,y1).

### Compared pairs

| # | App shot | Template shot | Viewport | Compared |
|---|---|---|---|---|
| P1 | `shots/app-slots-1440.png` | `templates/shell-side-nav-1440.png` | 1440×900 | frame, rail width, header, items, selected pill, footer |
| P2 | `shots/app-slots-390.png` | `templates/shell-side-nav-390.png` | 390×844 | phone top bar, gutters |
| P3 | `shots/app-shell-drawer-390.png` | `templates/shell-side-nav-390.png` | 390×844 | open drawer vs the template's closed bar (template drawer: **not captured**) |
| P4 | `shots/app-shell-rail-collapsed-1440.png` | `templates/shell-side-nav-1440.png` | 1440×900 | collapsed rail (template collapsed rail: **not captured**) |
| P5 | `shots/app-waiting-first-snapshot-1440.png` | `templates/shell-side-nav-1440.png` | 1440×900 | waiting state vs the template's `Layout`+`LayoutContent padding={6}` content |
| P6 | `shots/app-waiting-first-snapshot-390.png` | `templates/shell-side-nav-390.png` | 390×844 | same at phone width |
| P7 | `shots/app-stale-feed-offline-1440.png` | `templates/shell-side-nav-1440.png` | 1440×900 | stale notice placement (template banner slot: **not captured**) |
| P8 | `shots/app-stale-feed-offline-390.png` | `templates/shell-side-nav-390.png` | 390×844 | same at phone width |
| P9 | `shots/app-session-checking-1440.png` |, | 1440×900 | rail-less loading shell, **no template counterpart rendered** |
| P10 | `shots/app-session-checking-390.png` |, | 390×844 | same, **no template counterpart rendered** |

### What matches (measured, not assumed)

| Thing | App | Template |
|---|---|---|
| Rail width, expanded | 300px (edge at x=300) | 300px (edge at x=300) |
| Rail / content surface | (27,27,27) / (38,38,38) | (27,27,27) / (38,38,38) |
| Header mark | (8,8)–(39,39) | (8,8)–(39,39) |
| Header heading text | starts x=48, cap top y=18 | starts x=48, cap top y=18 |
| Item icon column | (17,99)–(30,112) | (17,99)–(30,112) |
| Item label column | starts x=40, y=100 | starts x=40, y=100 |
| Item pitch | 34px | 34px |
| Selected pill | (8,56)–(291,87), 283×32, (50,50,50) | (8,533)–(291,565), 283×32, (50,50,50) |
| Collapse chevron | (19,873)–(24,882) | (19,873)–(24,882) |
| Phone top bar (390) | y 0–48, logo (8,8)–(39,39), hamburger (360,18)–(371,29) | identical |

Sources: P1 for the 1440 rows, P2 for the 390 rows. The app's `Badge` on Slots is the
right component for a count (template uses `StatusDot` for status), so the differing
`endContent` is not a deviation.

### Differences

**D1, high, deviation from template. The waiting-for-first-snapshot text has no padding
at all.** `app-waiting-first-snapshot-1440.png`: the text sits at (302,6)–(463,15) against
a content column that starts at x=300 and y=0. `app-waiting-first-snapshot-390.png`: the
text sits at (0,54)–(163,63), flush to the viewport's left edge, 6px under the top bar.
Every other Destination is inset 20px (`app-slots-1440.png` h1 at x=320). Cause: the
`Section variant="transparent" padding={0}` at `CockpitShell.tsx:273` escapes its parent's
container padding, every Section applies `marginInlineStart/End: calc(-1 *
var(--container-padding-inline-start))` and a `:first-child` / `:last-child` block
equivalent (`Section.tsx:66-77`, applied unconditionally at `Section.tsx:273`), so it
cancels `LayoutContent padding={6}`. The template's own content composition is
`Layout > LayoutContent padding={6} > VStack` with **no** Section
(`templates/shell-side-nav/page.tsx:236-256`), and its padding is visible
(`shell-side-nav-390.png` first bubble at x=24). **This contradicts the Code health row
and Shell-F3, which call that wrapper a no-op.**

**D2, high, deviation from template. The stale notice is an in-page block, and it is
absent in the pre-first-snapshot state.** `app-stale-feed-offline-1440.png`: the notice is
(320,72)–(1419,141), inside the page gutter, below the "Slots" h1, above the summary line,
never above the rail and never full width. `app-stale-feed-offline-390.png`: (20,120)–(369,210),
same in-page placement at phone width. `app-waiting-first-snapshot-1440.png`: the rail reads
"Reconnecting…" (so `isStale` is true, `CockpitShell.tsx:141`) and **no notice renders
anywhere**, confirming the second half of Shell-F1. Template-side comparison: the shell
`banner` slot was not rendered, so this is measured against `AppShell --props` /
`AppShellWithBanner` (source) only, **not captured** for the template.

**D3, medium, deviation from template. The rail footer is not the template's footer
shape, and its status row is 6px off the item icon column.** Template footer
(`shell-side-nav-1440.png`): two `SideNavItem`s, icons at x=17, labels at x=40.
App footer (`app-slots-1440.png`): a hand-built block, status dot at x=23, "Live" label at
x=38, "Last snapshot 06:16:36 PM" at x=23, plus one `SideNavItem` whose icon is at x=19.
The dot is 6px right of the icon column and reads as a different kind of row from the items
around it. Same 23px offset in the drawer (`app-shell-drawer-390.png`, dot at x=94 with the
drawer edge at x=71). Confirms Shell-F4.

**D4, medium, deviation from template. The collapsed rail's status dot is off-axis and
carries no visible label.** `app-shell-rail-collapsed-1440.png`: the dot is (8,808)–(15,815),
centre x=11.5, while the nav icons are (17,99)–(30,112) (centre 23.5), the "Log out" icon is
(19,829)–(31,842) and the chevron is (21,873)–(26,882). The dot is 12px left of the column
and is the only thing in the rail that is not on the icon axis. A static shot cannot show
the `Tooltip` (`:172-186`), so "what the dot means" is invisible without hover.
Template collapsed rail: **not captured**.

**D5, medium, no template counterpart (the template ships no loading state); recorded as
an app defect against Shell-F3.** `app-session-checking-1440.png`: "Checking session…" is
(669,30)–(769,39), horizontally centred (centre x=719 of 1440) but pinned 30px from the
top of a 900px viewport, no spinner, no heading. `app-session-checking-390.png`: (144,30)–(244,39),
centre x=194 of 390, same top-pinned position. The waiting state (D1) is top-left, so the
two loading states do not even agree with each other. Both shots show a rail-less shell
with no phone top bar at 390.

**D6, low, deviation from template. The rail has no section divider and no headings.**
`shell-side-nav-1440.png` shows a `<Divider />` under "Library" (y≈157), a "Personal"
heading row with a collapse chevron at (265,174), and indented child items at x=40.
`app-slots-1440.png` shows one flat list of four items and no divider, because the app
uses a single hidden-heading section (`CockpitShell.tsx:232`). Content-driven and
defensible with four Destinations, but no spec line or code comment claims it, so it is
recorded as a deviation rather than an intentional choice.

**D7, low, deviation from template. The stale notice duplicates the rail footer.**
`app-stale-feed-offline-1440.png`: the rail footer reads "Offline / Last snapshot 06:19:00 PM"
while the notice reads "Showing the last snapshot from 06:19:00 PM. Reconnecting
automatically." The same fact is stated twice in two different components, which is what
Shell-F1 + Shell-F4 would collapse into one status row.

**D8, not an app deviation, Astryx owns both.** (a) In the drawer the footer is not
bottom-pinned: `app-shell-drawer-390.png` has its last ink at y=302 (the "Log out" row) of
an 844px drawer, whereas the desktop rail pins the footer at y 765–842 of 900
(`app-slots-1440.png`). `SideNav` composes drawer mode as header → items → footer in flow
(`SideNav.tsx:889-913`), and the app passes the same `SideNav` in both modes. (b) The drawer
panel paints the content surface (38,38,38), not the rail surface (27,27,27), and is
right-anchored with a 70px dimmed backdrop strip (x 0–69 at (7,7,7), 1px border at x=70).
Consequence for the app: the status block reads as a fifth nav row under Config on phones.
The template's drawer was not rendered, so neither can be compared, **not captured**.

**D9, not an app deviation, Astryx owns it.** In the collapsed rail the header mark moves
to (4,8)–(35,39) (centre x=19.5) while the icon column stays centred at x=23.5; expanded it
is (8,8)–(39,39) (centre 23.5). The app passes the same `SideNavHeading` in both states.
Template collapsed rail: **not captured**.

### Answers the renders give to "Needs human verification"

- Shell-F1: the notice is in-page at both widths (D2), and it is missing in the
  pre-snapshot state while the feed is stale, both claims confirmed.
- Shell-F3: both loading states are bare text (D5); the waiting state's padding is worse
  than the source assumed (D1).
- Shell-F4: the collapsed footer and the expanded footer are both visibly off the item
  axis (D3, D4). The predicted "drawer shows expanded items beside a collapsed footer"
  was **not** reproduced, `app-shell-drawer-390.png` was taken with the rail expanded, so
  both render expanded. What the drawer does show instead is D8.
- Shell-F5: no root-background sliver around the signed-out column at 1440 or 390
  (`app-session-checking-*.png` are uniformly (38,38,38)); the `variant="surface"` claim
  of "no visible change" holds.
- Shell-F7: AppShell **does** draw a phone top bar at 390 (`app-slots-390.png`, y 0–48), so
  `viewport-fit=cover` would change the rendering.
- Shell-F8: still unanswerable, no console capture.

### Severity count

2 high (D1, D2), 3 medium (D3, D4, D5), 2 low (D6, D7); D8 and D9 are framework-owned and
not app deviations.
