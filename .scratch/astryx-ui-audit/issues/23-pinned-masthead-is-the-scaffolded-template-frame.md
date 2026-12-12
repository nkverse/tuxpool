# 23: The whole masthead is pinned in the `Layout` header slot

**What to build:** Nothing is built here: the pinned masthead is the frame of the template Slots was scaffolded from, so the finding is closed.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: high
Screen: Slots
Source finding: Slots-F2, R1, R14
Pass: first

## Acceptance criteria

- [ ] No change is made to the pinned masthead. Proven by the ticket's `Status: wontfix` and spec decision 16.
- [ ] The pinned chrome still measures 167px of 900px at 1440 and 365px of 844px at 390 with no banner, and `[data-testid="pool-summary"]` still resolves in the masthead. Proven by a browser render of Slots.

## Problem

`web/src/SlotTable.tsx:682-743` puts the `Heading level={1}`, the stale banner,
the Summary line, the search `TextInput`, the runtime `Selector`, the slot count
and the View options `Popover` in the `Layout` header slot, so all of it stays
pinned while the table scrolls underneath.

Measured cost: the pinned chrome is 167px of the 900px viewport at 1440 and
365px of 844px at 390 (`app-slots-1440.png`, `app-slots-390.png`), rising to
257px and 475px with the stale banner.

## Reference

- The finding rested on `table-page`'s masthead rule: "**The masthead scrolls.**
  Title, actions and those facts sit in the content, not in the `Layout` header
  slot" (`/tmp/opencode/astryx-templates/table-page/page.tsx:112-119`, repeated
  at `:872-879`).
- R1: the scaffolded `table-filter` pins the same slot,
  `LayoutHeader hasDivider` → `Section variant="transparent" padding={4}` →
  `VStack gap={4}` → title row + filter row
  (`/tmp/opencode/astryx-templates/table-filter/page.tsx:4363-4511`). Against
  the template this screen was built from, the app's frame is the template's own
  frame.
- Spec decision 16: Slots and Exits are judged against `table-filter`. Findings
  that existed only because they were measured against `table-page` are closed
  as `wontfix`, "notably the pinned masthead (Slots-F2)".

## Fix

None. Closed by spec decision 16: `table-filter` pins the same
`LayoutHeader` + `Section` frame, so the app matches its yardstick. Do not move
the heading, the stale banner or the Summary line into `LayoutContent`.

Dependency to carry, not a competing fix: the stale banner's contribution to
the pinned chrome (R16, `app-stale-feed-offline-1440.png` and
`app-stale-feed-offline-390.png`: +90px at 1440, +110px at 390) is changed by
spec decision 18, which moves the banner into `AppShell`'s banner slot. That
change belongs to the shell, see issue 33, which names the shell as owner.

## Behaviour change

No change is made. (Had the finding been actioned: before, heading, stale
banner and Summary line stay pinned while the table scrolls under them; after,
they scroll away and only the narrowing row stays pinned.)

## Verify

Nothing to verify for this issue. If decision 16 is ever revisited, the pinned
chrome height is the measurable: 167px at 1440 and 365px at 390 with the banner
absent.

## Not verified

- No render shows the Slots table scrolled, so the pinning is measured as
  chrome height, not observed as a scroll.
- `table-filter` was never rendered, so "match with `table-filter`" is a source
  reading (spec decision 22).
