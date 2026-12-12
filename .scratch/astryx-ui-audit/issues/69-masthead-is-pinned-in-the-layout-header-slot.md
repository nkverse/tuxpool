# 69: The Commands masthead is pinned in the `Layout` header slot behind a full-width divider

**What to build:** The Commands masthead either scrolls away with the log, or its pin is documented as a deliberate convention.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: low
Screen: Commands
Source finding: Commands-F5; commands.md Rendered evidence H1, H2
Pass: second

## Acceptance criteria

- [ ] With the log scrolled at 1440x900 and 390x844, the masthead behaves as decided: it scrolls away, or it stays pinned with the convention documented. Proven by a browser render of the scrolled Commands Destination; `[data-testid="command-row"]` must still resolve.

## Problem

`web/src/CommandLog.tsx:43-58` puts the whole masthead, the `Heading level={1}`, the record count
and the stale banner, in the `Layout` header slot as a `LayoutHeader hasDivider`, so it stays pinned
while the log scrolls. `table-page`, the yardstick for this screen (spec decision 7), keeps its
masthead in the scrolling content and says why: "Title, actions and document facts are one masthead,
and it scrolls… A document's own title is not chrome… Keep the slot for what stays useful mid-scroll"
(`pages/table-page/page.tsx:872-880`).

H1 reads the difference in the render: in `app-commands-1440.png` the masthead is a 72px band with a
full-width 1px divider under it (y=72, x 296→1439; y=120, x 0→389 at 390 in
`app-commands-390.png`), while `table-page-1440.png` and `table-page-390.png` have no header band and
no divider, the title is the first block of the scrolling content. H1 also shows the divider is an
app-wide convention rather than a one-screen slip: `app-exits-empty-1440.png` has the same hairline
under the Exits toolbar.

H2 marks what the render cannot settle: every shot is at scroll top, so whether the masthead stays
pinned while the log scrolls, the whole point of the finding, is `not captured`. F5 stays a source
claim.

The justification is also getting weaker. The stale banner was the only part of this header that
earned a pin, and issue `01-stale-feed-banner-not-in-appshell-slot.md` moves it into AppShell's
banner slot, deleting `staleBanner` from `web/src/CommandLog.tsx:23,32,54`. What is left pinned is a
title and a count, on a screen with no filters and no actions.

## Reference

- `pages/table-page/page.tsx:872-880`, the masthead-scrolls rule quoted above.
- `astryx docs is-my-code-good`, a documented app convention is not a finding merely for differing
  from a generic pattern. Nothing in `web/AGENTS.md` documents this one.
- The two yardsticks now disagree, which is why this needs a person: Slots' pinned masthead was
  closed as `wontfix` because the template Slots was scaffolded from pins it
  (issue `23-pinned-masthead-is-the-scaffolded-template-frame.md`, spec decision 16), while Commands
  is judged against `table-page`, which does not. See also issue
  `33-stale-banner-in-pinned-masthead-is-shell-owned.md`.

## Fix

Pending the decision. Two options, and either must be applied to all three Destinations:

1. **Keep the pin and document it** in `web/AGENTS.md`, "the `Layout` header slot owns the
   Destination title", with the reason. The reason can no longer be the stale banner once issue 01
   lands, so it needs a new one.
2. **Move the masthead into `LayoutContent`** and leave the header slot empty (or drop it), so the
   title and count scroll away with the log, as `table-page` does.

`LayoutHeader hasDivider` (`web/src/CommandLog.tsx:44`) is what paints the hairline; it goes with
option 2 and stays with option 1.

## Behaviour change

Yes, if option 2: the title and count stop being pinned and scroll away with the log, and the 72px
band with its divider disappears from the top of the screen. No change under option 1 beyond the
documentation.

## Verify

- Render the Commands destination **scrolled** (no scrolled shot exists today) at 1440×900 and
  390×844, and confirm the chosen behaviour.
- If option 2, confirm the header and content still sit on one content line and that nothing else
  depended on the header slot.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- Pinning under scroll was never captured (H2).
- The stale banner inside the Commands header was never rendered, the offline shots are of Slots
  (`commands.md`, "Not captured").
- This is a cross-Destination decision; the Commands screen is the weakest case for the convention
  because it has no filters or actions in the header.

## Decision

Decided in the implementation pass (user delegated): No change will be made: accept the pinned
masthead as the app-wide destination convention. The scaffold family pins its masthead in a header
slot and sharing one pinned-title behaviour beats matching the scrolling document masthead on this
one screen. After ticket 01 the pin carries title plus count in the same role as the sibling pinned
filter headers.
