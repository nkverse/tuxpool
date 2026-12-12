# 59: The Inspector's status row is a dot and a word where the template leads with a `Badge`

**What to build:** The Exits Inspector's status row leads with a badge carrying the exit's state, as the template's panel header does.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Exits
Source finding: exits.md Rendered evidence R3
Pass: second

## Acceptance criteria

- [ ] With `[data-testid="exit-inspector"]` open for a leasable, a held and an unverified exit, the status row reads correctly in each and the badge carries a state rather than the slot name. Proven by browser renders of the three states.
- [ ] The panel geometry is unchanged. Proven by the same renders.

## Problem

The row above the Inspector's heading is a `StatusDot` plus the slot name
(`web/src/ExitTable.tsx:779-787`), "slot-0" at y≈158 in `app-exit-inspector-1440.png`, so the panel header
reads as a dot and a word.

`table-filter` leads the same row with a `Badge` and a second `StatusDot` before the supporting text
(`table-filter/page.tsx:4179-4191`), so its panel header reads as a chip row.

## Reference

Spec decision 16 makes `table-filter` the yardstick (issue 43), so the difference is real, but the
template's `Badge` carries an enumerated state, and the app has none to put there: the slot name is not a
count or a state, and the exit's live/held state is already carried by the `StatusDot` at `:780-783`.

The audit's own rubric rules the other way for a decorative chip: "Badge as decoration, reserve it for
counts and enumerated states" (`.scratch/astryx-ui-audit/rubric.md:92`; the project's Astryx rules say
"Badge = counts only"). Adding a `Badge` to this row purely to match the template would trade a template
difference for a doc violation.

## Fix

A person decides between:

- **(a)** leave the row as is and record the divergence, the app has no enumerated state for a `Badge`, and
  the state it does have is already on the `StatusDot`;
- **(b)** add a `Badge` carrying a genuine enumerated state, e.g. the exit's "leasable" / "held" word
  (`:781-782`, `:374-375`) or its verification state, and let the slot name stay as supporting text.

Not `ready-for-agent`: option (b) needs a decision about which state earns the chip, and adding one for
decoration is explicitly ruled out by the rubric.

## Behaviour change

Yes, under (b): a chip appears at the head of the Inspector's status row. No change under (a).

## Verify

Render the Inspector for a leasable exit, a held exit and an unverified exit, and confirm the row reads
correctly in each. If (b) is chosen, confirm the `Badge` carries a state and not the slot name.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

`table-filter` was never rendered, so its chip row is a source reading (decision 22). The panel was captured
only in the default seeded state, the held and unverified variants were not rendered at any width, and the
`BottomSheet` Inspector at a compact width was never captured.

## Decision

Decided in the implementation pass (user delegated): Lead the Inspector status row with a Badge,
green Verified or red Unverified, keeping the live StatusDot and slot-name supporting text
unchanged. The badge carries verification state the dot does not carry, not the slot name and not a
duplicate of the dot word.
