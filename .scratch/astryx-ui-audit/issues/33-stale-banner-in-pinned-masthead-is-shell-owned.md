# 33: The stale-feed banner is inset inside the pinned masthead and adds 90–110px of chrome

**What to build:** Nothing is built on Slots: the stale-feed banner leaves the pinned masthead when the shell's banner move lands, so this copy stays closed as `wontfix` naming the shell.

**Blocked by:** 01

**Status:** wontfix

Severity: medium
Screen: Slots
Source finding: R16
Pass: first

## Acceptance criteria

- [ ] No change is made in `web/src/SlotTable.tsx` for this finding. Proven by the ticket's `Status: wontfix` and by the shell owner it names.
- [ ] After ticket 01 lands, the Slots header-slot hairline returns to y=167 at 1440 with the banner present in the shell's slot. Proven by a browser render of the stale state on Slots; no testid exists for the banner, so one would need adding.

## Problem

`web/src/SlotTable.tsx:692` renders `{staleBanner}` inside the pinned
`LayoutHeader`, where the `Section`'s 20px padding insets it on both sides. In
`app-stale-feed-offline-1440.png` the error `Banner` spans x=320..1419, 67px
tall at 1440 and three lines at 390, and it moves the header-slot hairline from
y=167 to y=257 at 1440 (+90px) and from y=365 to y=475 at 390 (+110px).

The content is app-intentional, the Live feed banner is shell-owned and named
in `GLOSSARY.md`, but the frame is not the template's: `table-filter` has no
banner, and its only header status affordance is a full-bleed `ProgressBar`
above the `Section`
(`/tmp/opencode/astryx-templates/table-filter/page.tsx:4371-4378`).

## Reference

- Spec decision 18: "**Stale-feed banner moves into AppShell's banner slot** so
  every Destination shows it, including Config and the pre-first-snapshot state.
  Behaviour change."
- Spec, issue files: "the stale-feed banner and anything the Slots audit marked
  'owned by shell audit' belong to the shell. The other screen writes its copy
  as `wontfix` naming the owner."

## Fix

None on this screen. **Owner: the Cockpit shell audit** (range `01-19`).

Dependency: the shell's move of the banner into `AppShell`'s banner slot
(decision 18) is what changes this. When it lands, `staleBanner` stops being
placed at `web/src/SlotTable.tsx:692` and the +90px/+110px of pinned chrome
measured here disappears. This file records the dependency so the Slots pass
does not write a competing fix, and so the pinned-masthead issue (31) is not
reopened for the banner's sake.

## Behaviour change

No change is made here. (Decision 18 is a behaviour change owned by the shell:
the banner becomes visible on every Destination, including Config and the
pre-first-snapshot state.)

## Verify

Nothing to verify on the Slots screen. After the shell's change, the
header-slot hairline at 1440 should return to y=167 with the banner present in
the shell's slot.

## Not verified

- The reconnecting banner variant with a snapshot on screen was never captured;
  only the offline variant was.
- The banner's own content and wording were not audited here, they belong to
  the shell.
