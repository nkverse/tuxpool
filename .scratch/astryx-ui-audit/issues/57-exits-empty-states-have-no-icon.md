# 57: Both empty states render title and description with no icon

**What to build:** Both Exits empty states show an icon above their title, as the template's no-match state does.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Exits
Source finding: exits.md Rendered evidence R4
Pass: second

## Acceptance criteria

- [ ] The no-match state at 1440x900 and 390x844 shows a large search glyph above its title inside `[data-testid="exits-empty"]`. Proven by a browser render of the no-match state.
- [ ] The title still sits at about y=187 in the content area. Proven by the same render.

## Problem

Neither `EmptyState` passes an icon: the "No exits yet" state (`web/src/ExitTable.tsx:1048-1052`) and the
"No exits match these filters" state (`:1054-1066`) both render title + description only.
`app-exits-empty-1440.png` and `app-exits-filter-no-match-1440.png` show nothing above either title.

`table-filter`'s no-match `EmptyState` passes `icon={<Icon icon={SearchIcon} size="lg" />}`
(`table-filter/page.tsx:4519`), so the template's state shows a large search glyph above the title where the
app's shows nothing.

## Reference

Spec decision 16 makes `table-filter` the yardstick for this screen (issue 43), so the icon is a real
difference from the template. Neither `table-page` nor `table-inbox` was rendered in an empty state, so
`table-filter` is the only reference available.

## Fix

A person picks the icon per state, which is why this is not `ready-for-agent`:

- **No-match state (`:1054-1066`)**, the template's choice is specified: add
  `icon={<Icon icon={SearchIcon} size="lg" />}` and import `SearchIcon` from
  `@heroicons/react/24/outline` alongside the existing imports (`web/src/ExitTable.tsx:43-47`).
- **"No exits yet" state (`:1048-1052`)**, no template counterpart exists and no icon is specified. Either
  leave it icon-less or pick one; do not copy the search glyph onto a state that is not a failed search.

## Behaviour change

Yes. An icon appears above the title of the no-match state (and of the snapshot-empty state, if one is
chosen for it).

## Verify

Render both states at 1440 and 390 and confirm the no-match state shows the large search glyph above its
title, with the title still at about y≈187 in `LayoutContent padding={4}`.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

Neither template was rendered in an empty state (R4), so the glyph's size and spacing are a source reading
of `table-filter/page.tsx:4519`. The empty and no-match states were never captured at 390. No
`EmptyState` icon rendering in 0.7.17 was observed on this screen.

## Decision

Decided in the implementation pass (user delegated): Give the no-match empty state the template
SearchIcon at large size, and give the no-exits-yet state the ServerStackIcon at large size as the
app mark for the exit inventory. Import both icons from the outline heroicons set.
