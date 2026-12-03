# 03: Host the cockpit in the sidebar shell

**What to build:** Signed-in operators land in the shipped left-sidebar shell. Slots, Exits,
Commands and Config are four sidebar destinations with working selection; Slots carries the
slot count; the account footer holds the feed status, the last snapshot time and Log out.
The top bar, the tab strip and the four transparent section wrappers are gone. Destinations
still show their current content until later tickets rebuild them.

**Blocked by:** 02.

**Status:** resolved

- [x] The signed-in cockpit renders the sidebar shell template's frame, spacing and padding,
      with no hand-composed navigation.
- [x] All four destinations are reachable in one click, and the current destination is
      visibly selected.
- [x] The Slots destination shows the slot count in its own sidebar item.
- [x] The sidebar footer shows the live feed status, the last snapshot time and Log out; the
      standby "Signed in" label is gone.
- [x] Below the template's breakpoint the rail folds into a drawer that still reaches every
      destination.
- [x] Session expiry, reconnection status and logout still behave exactly as before.
- [x] The browser scenario navigates by destination instead of by tab and passes.
- [x] The Astryx doctor reports no warnings on the built output.

## Comments

- Branch: `ticket/03-sidebar-shell`
- Implementation commit: `d7f3c01b` (merge of `feat/cockpit-ui-redo`: `fa963ea3`)
- Shell: the signed-in cockpit is the shell-side-nav template's `AppShell` + `SideNav`
  (`contentPadding={0}`, `Layout` + `LayoutContent padding={6}`), with the template's
  collapsible/resizable rail and its auto drawer below `md` (768px). The hand-composed top
  bar, tab strip and Section tab panels are gone.
- Navigation: `SideNavItem` destinations `Slots`, `Exits`, `Commands`, `Config` with
  `isSelected`, one-click `onClick`, and the Slots `Badge` count as `endContent`. Test ids
  are `destination-slots`, `destination-exits`, `destination-commands`, `destination-config`;
  the four `tab-*` ids are retired.
- Footer: account `SideNavSection` with the live feed `StatusDot` + `feed-status` label,
  `last-snapshot` supporting text and `logout`; the standby "Signed in" label is removed. A
  collapsed rail keeps the status dot and an icon-only logout.
- The destination bodies (SlotTable, ExitTable, CommandLog, ConfigEditor) and the pool
  totals are unchanged; only their transparent Section wrappers were removed.
- `scripts/cockpit-scenario.mts` now navigates by destination and visits all four rail items
  before returning to Slots.
- Checks: `npm run lint` pass; `npm test` 297 pass; `npm run e2e:browser` pass (stop
  delivered → acked, start dispatched); `npm --prefix web run build` pass;
  `npx astryx doctor --built dist` pass 26, warn 0, fail 0.
- Breakpoint bind-check: desktop 1280×900 and narrow 700×800 (below `md`) driven with
  `agent-browser`; every destination was reached from the drawer and the rail's collapse and
  expand were exercised with no console/page errors.
- Screenshots: `/tmp/opencode/cockpit-ui-redo-notes/screens/03-desktop.png`,
  `/tmp/opencode/cockpit-ui-redo-notes/screens/03-narrow.png`.
- Deviations: none. The login shell keeps its ticket-09 card and drops the old top bar too.
