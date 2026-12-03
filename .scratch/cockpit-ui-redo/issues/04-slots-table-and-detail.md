# 04: Rebuild Slots as a stat strip and a template table with slot detail

**What to build:** The Slots destination becomes the shipped filterable-table template: a
single-line pool stat strip above a full-bleed table that supports the template's filtering,
sorting and column/density controls. Activating a row opens the template's resizable
right-hand inspector with that slot's identity and a link to its GitHub run. Slot commands
stay reachable from the row during this slice so the destination never loses functionality.

**Blocked by:** 01, 03.

**Status:** ready-for-agent

- [ ] The seven pool totals render as one row of label-over-number cells with no card
      containers; an unmetered allowance reads "unmetered".
- [ ] The table fills the destination rather than sitting in a capped column, and uses the
      template's header, filter, sort and column/density controls.
- [ ] Rows stay an even height — no wrapped stack of buttons or reason text in a cell.
- [ ] Activating a row opens the inspector with phase, desired state, bucket, spend,
      allowance, age, last seen and the GitHub run link.
- [ ] Closing the inspector returns the table to full width.
- [ ] The empty state still says what to do next, and the stale-feed banner still appears
      while the feed is down.
- [ ] The browser scenario still sees the slot table render and can still stop and start a
      slot.

