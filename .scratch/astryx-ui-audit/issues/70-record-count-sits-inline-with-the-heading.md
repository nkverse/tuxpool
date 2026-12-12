# 70: The record count sits inline with the H1 instead of in a `MetadataList` below the title

**What to build:** The command count reads as a labelled fact under the title, or the inline convention is documented.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: low
Screen: Commands
Source finding: commands.md Rendered evidence H3
Pass: second

## Acceptance criteria

- [ ] At 1440x900 and 390x844 the count reads as decided: a labelled fact below the title, or inline with the documented convention. Proven by a browser render of the Commands Destination.
- [ ] The empty-log case still reads correctly, with the empty state in `[data-testid="commands-empty"]`. Proven by a render of the empty state.

## Problem

`web/src/CommandLog.tsx:47-52` renders the count in the same `HStack` as the heading,
`<Heading level={1}>Commands</Heading>` beside `<Text type="supporting" color="secondary">{countLabel}</Text>`,
where `countLabel` is built at `web/src/CommandLog.tsx:34-37` ("No commands" / "8 commands").

H3 reads it in `app-commands-1440.png`: "Commands  8 commands" on one line, with the count's cap
height at 8px against the H1's 16px. `table-page-1440.png` and `table-page-390.png` put record-level
facts in a `MetadataList` below the title, label above value, four columns at 1440 and one column
at 390, which is the frame the spec scopes this screen's header to (spec decision 7: "header and
empty state against `table-page`").

Nothing documents the inline shape. `GLOSSARY.md:192-193` defines **Summary line** for the slot
table only, and `web/AGENTS.md` documents no header convention. Slots and Exits also keep their
counts out of a `MetadataList`, so this is an app-wide shape rather than a Commands slip, the same
framing as issue 69.

## Reference

- The template's facts block: `pages/table-page/page.tsx:895-901`,
  `<MetadataList columns="multi" orientation="vertical" label={{position: 'top'}}>` with
  `MetadataListItem label` rows.
- `GLOSSARY.md:190-192`, **Summary line**: "The one-line totals above the slot table."
- The Slots Summary line has its own open issue
  (`27-summary-line-shrinks-text-and-orphans-separator.md`); this issue is the Commands count, not
  that component.

## Fix

Pending the decision, because the shape is app-wide:

1. **Move the count into a `MetadataList` below the title**, matching the template's facts block,
   which also puts it inside the masthead decision of issue 69 (scrolling content versus pinned
   header slot).
2. **Keep it inline and document the convention** in `web/AGENTS.md`, alongside whatever issue 69
   decides about the masthead.

Either way, an owner has to be named for the app-wide shape. If the shell or the Slots audit writes
this same problem, this copy becomes `wontfix` naming that owner.

## Behaviour change

Yes, under option 1: the count moves out of the heading line into a labelled facts block below the
title, and the header grows by that block's height. No change under option 2 beyond the
documentation.

## Verify

- Render the Commands destination at 1440×900 and 390×844 and compare the header against
  `table-page-1440.png` and `table-page-390.png`: the count should read as a labelled fact below the
  title (option 1) or as a documented inline convention (option 2).
- Confirm the empty-log case still reads correctly, `countLabel` is "No commands" when there are no
  rows (`web/src/CommandLog.tsx:34-37`) and the empty state replaces the list entirely
  (`:61-67`).

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- The template's `MetadataList` was read in source and in the two template shots; it was not
  rendered in an empty state.
- H5 records that the title type scale itself is like-for-like (H1 cap height 16px in
  `app-commands-1440.png`, `app-slots-1440.png` and `table-page-1440.png`), so nothing here is a
  type-scale finding.

## Decision

Decided in the implementation pass (user delegated): No change will be made: accept the inline
record count as the app-wide shape, since sibling destinations also keep counts inline. The table-
page MetadataList is a multi-fact document block that a single count does not warrant, and inside
the pinned header it would only grow the band.
