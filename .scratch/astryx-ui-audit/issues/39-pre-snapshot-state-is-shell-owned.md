# 39: The pre-snapshot state is a bare `Text`, not an `EmptyState`

**What to build:** Nothing is built on Slots: the pre-first-snapshot state is the shell's, and this copy stays closed as `wontfix` naming the shell.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: low
Screen: Slots
Source finding: Slots-F14
Pass: first

## Acceptance criteria

- [ ] No change is made in `web/src/SlotTable.tsx` for this finding. Proven by the ticket's `Status: wontfix` and by the shell owner it names.

## Problem

`web/src/CockpitShell.tsx:268-278` renders the pre-first-snapshot state as
`<Text type="supporting">Waiting for the first snapshot…</Text>` inside a bare
`Layout`. The state is correct in kind but carries no loading affordance, and it
is owned by the shell rather than by the Slots Destination.

## Reference

- `component EmptyState --dense`: "EmptyState shows a placeholder for empty
  lists, zero search results, first-time setups. Always include a title and next
  step." `component --list` also ships `Skeleton` and `Spinner`.
- The finding itself records the ownership question: "`CockpitShell.tsx` belongs
  to the shell audit; confirm who owns the change before fixing."
- Spec, issue files: "the stale-feed banner and anything the Slots audit marked
  'owned by shell audit' belong to the shell. The other screen writes its copy
  as `wontfix` naming the owner."

## Fix

None on this screen. **Owner: the Cockpit shell audit** (range `01-19`). The
shell's own issue should carry the fix, `<EmptyState title="Waiting for the
first snapshot" description="The live feed has not delivered pool state yet." isCompact />`
or a `Skeleton` table region, because the state renders for every Destination,
not only Slots.

## Behaviour change

No change is made here.

## Verify

Nothing to verify on the Slots screen. The state is visible in
`app-waiting-first-snapshot-1440.png` and
`app-waiting-first-snapshot-390.png` for the shell audit to work against.

## Not verified

- The shell audit's own findings were not read for this issue; this file records
  only that the Slots copy is closed and names the owner.
