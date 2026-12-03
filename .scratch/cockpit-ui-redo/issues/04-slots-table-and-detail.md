# 04: Rebuild Slots as a stat strip and a template table with slot detail

**What to build:** The Slots destination becomes the shipped filterable-table template: a
single-line pool stat strip above a full-bleed table that supports the template's filtering,
sorting and column/density controls. Activating a row opens the template's resizable
right-hand inspector with that slot's identity and a link to its GitHub run. Slot commands
stay reachable from the row during this slice so the destination never loses functionality.

**Blocked by:** 01, 03.

**Status:** resolved

- [x] The seven pool totals render as one row of label-over-number cells with no card
      containers; an unmetered allowance reads "unmetered".
- [x] The table fills the destination rather than sitting in a capped column, and uses the
      template's header, filter, sort and column/density controls.
- [x] Rows stay an even height — no wrapped stack of buttons or reason text in a cell.
- [x] Activating a row opens the inspector with phase, desired state, bucket, spend,
      allowance, age, last seen and the GitHub run link.
- [x] Closing the inspector returns the table to full width.
- [x] The empty state still says what to do next, and the stale-feed banner still appears
      while the feed is down.
- [x] The browser scenario still sees the slot table render and can still stop and start a
      slot.

## Comments

- Branch: `ticket/04-slots-table`, based on `feat/cockpit-ui-redo`.
- Commit: `4a20f6c3`.
- Checks: `npm run lint` (pass), `npm test` (297 pass), `npm run e2e:browser` (pass),
  `npm --prefix web run build` (pass), `cd web && npx astryx doctor --built dist`
  (26 pass, 0 warn, 0 fail).
- Screenshots: `/tmp/opencode/cockpit-ui-redo-notes/screens/04-slots-desktop.png`
  (1280×900, inspector open) and `04-slots-narrow.png` (700×800).
- Shell seam: removed the global "Cockpit" heading and always-visible totals; table
  destinations get a full-height `Layout` with zero-padded content, Config keeps its
  640-wide content column, and the stale-feed banner moved to a shell `LayoutHeader` so it
  stays visible on every destination.
- Row actions remain in a single-line Actions column for this slice; disabled reasons are
  tooltips only, and ticket 05 can move the controls into the inspector without changing
  the scenario ids.
