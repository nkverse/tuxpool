# 71: The log has no `contentWidth`, so entries stretch to the full viewport, and the template reference cannot be scored

**What to build:** On a wide window the command log is capped and centred instead of stretching the full viewport.

**Blocked by:** 63

**Status:** ready-for-agent

Severity: low
Screen: Commands
Source finding: Commands-F6; commands.md Rendered evidence N7, N8
Pass: second

## Acceptance criteria

- [ ] At 1440x900 with the cap applied, the header and the log stay on one content line and the row measure is capped. Proven by a browser render of the Commands Destination; `[data-testid="command-row"]` must still resolve.
- [ ] Nothing changes at 390x844. Proven by a render at that width.

## Problem

`web/src/CommandLog.tsx:40-43` renders `<Layout height="fill" padding={0} …>` with no
`contentWidth`, so the log spans the whole region.

N7 measures the cost in `app-commands-1440.png`: at 1440 the widest text inside an entry card is
296px of the card's 1055px, 28% used, 72% empty. The sibling Destinations are full-bleed tables
where no cap is right (`web/src/SlotTable.tsx:678-682`, `web/src/ExitTable.tsx:992-997`); a command
log is a list, not a data grid.

**The template side of this finding must not be scored from the render.** Per spec decision 22 and
N8: `table-page-1440.png` shows the H1 at x=17 and the action's right edge at x=1423, the full 1440
window, although the scaffold sets `contentWidth={960}`
(`pages/table-page/page.tsx:862`), while `shell-side-nav-1440.png`, which sets `contentWidth={768}`,
*does* show a capped, centred column. The bare-page render app does not reproduce `table-page`'s
internal content-width alignment, and the cause was not established from the PNGs. So `table-page`'s
960 cap is a source reading only, and the app-side observation stands on its own.

## Reference

- `astryx docs layout`, step 1, "Data views take the full width of their region; text, forms and
  lists sit in a column capped by Layout contentWidth (640 for text and forms, 960 for mixed
  content)".
- `Layout`'s `contentWidth` (`web/node_modules/@astryxdesign/core/dist/Layout/Layout.d.ts:40-57`)
  caps the aligned content in every slot, so header and content stay on one content line.

## Fix

Pending the judgement below; the code change itself is one prop:

```tsx
<Layout height="fill" padding={0} contentWidth={960} …>
```

(`web/src/CommandLog.tsx:40`).

**What would be needed to judge this properly**, in place of the template shot:

1. Render `table-page` inside a shell or context that reproduces `Layout`'s internal content-width
   alignment (the artefact in N8), then compare the Commands header and entries against it; **or**
2. Decide from `Layout`'s `contentWidth` implementation and docs
   (`Layout/Layout.d.ts:40-57`) rather than from any render, treating 960 as a documented cap for
   lists; **or**
3. Apply `contentWidth={960}` to the app and compare the Commands render against the current
   full-width one, the app-side comparison is the one the render pass can actually support.

Note the dependency on issue 63: once entries are rows rather than cards, N7's "72% empty card"
measurement no longer describes anything. The question becomes whether the row's text measure should
run the full window.

## Behaviour change

Yes, if applied: on a window wider than 960px the log column is centred and capped; before, it spans
the window. Sibling Destinations are full-bleed by design, so a capped Commands column will look
different from Slots and Exits beside it.

## Verify

- Render the Commands destination at 1440×900 with and without `contentWidth={960}` and compare the
  header/content alignment and the row measure.
- Confirm the header and the content stay on one content line at 1440 and that nothing changes at
  390.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- Whether the operator wants a full-width log, a product call, and the reason this is not
  `ready-for-agent`.
- The template reference is unscorable from `table-page-1440.png` (N8, decision 22); no re-render was
  done for this screen.

## Decision

Decided in the implementation pass (user delegated): Set contentWidth to 960 on the CommandLog
Layout after ticket 63, keeping header and rows on one content line. Commands is a list not a data
grid so sibling tables stay full-bleed by design, and nothing changes at phone width.
