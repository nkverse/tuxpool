# 07: Rebuild Commands as a timeline

**What to build:** The Commands destination renders the pool-wide command log as the shipped
activity timeline instead of a table, keeping the same fields, ordering and status wording.

**Blocked by:** 03.

**Status:** resolved

- [x] Each entry shows time, action, slot, issuer, status and result.
- [x] Ordering and status wording are exactly as today.
- [x] `delivered` and `acked` both remain legible as distinct states.
- [x] An empty log renders the template's empty state with guidance, not a blank pane.

## Comments

- Branch: `ticket/07-commands-timeline`
- Implementation commit: `d53295b1`
- Files: `web/src/CommandLog.tsx`; `.scratch/cockpit-ui-redo/issues/07-commands-timeline.md`.
- Timeline: detail-page `Section` + `VStack` + `Card variant="muted"` entry, with the
  `StatusDot` where the template puts the avatar. Each entry keeps time (`HH:MM:SS`),
  action, slot, issuer, exact lowercase status word and the result or `—`. Entries stay in
  `commandRowModels` snapshot order (oldest first, newest last), with the template's
  `StatusDot` tone map so `queued`/`delivered`/`acked`/`failed` differ by dot and word.
- Empty state: same `No commands yet` guidance and `commands-empty` id inside the timeline
  section.
- Ids preserved: `command-status`, `command-result`, `command-row` (one per entry, as
  before), `commands-empty`.
- Checks: `npm run lint` pass; `npm test` 297 pass; `npm run e2e:browser` pass; `npm
  --prefix web run build` pass; `npx astryx doctor --built dist` pass 26, warn 0, fail 0.
- Screenshots: `/tmp/opencode/cockpit-ui-redo-notes/screens/07-commands-desktop.png`
  (1280×900), `/tmp/opencode/cockpit-ui-redo-notes/screens/07-commands-narrow.png`
  (700×800, rail folded to the drawer).
- Deviation: the destination renders its own full-height `Layout` as the ticket asks while
  the ticket-03 shell still supplies its outer `LayoutContent`/`Cockpit` heading; ticket 04's
  content seam owns removing that duplicate outer framing.
