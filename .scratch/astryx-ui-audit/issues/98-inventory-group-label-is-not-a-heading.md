# 98: The Inventory group label is a small secondary `Text type="label"` with no rule under it, where the template's group headings are `Heading level={3}` + `Divider`

**What to build:** The Inventory group label reads as a heading with a rule under it, as the settings template's group headings do.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Config
Source finding: config.md Rendered evidence D7
Pass: second

## Acceptance criteria

- [ ] At 1440x900 the group label renders as the decided shape: a `Heading level={3}` with a divider under it, or the documented label. Proven by a browser render of the Config Destination.

## Problem

The slot list's header is a small secondary label (`web/src/ConfigEditor.tsx:301-305`). In `app-config-1440.png`
"Current slots (3 of 50)" renders at y206–218, 10px tall, in the secondary colour, with no rule below it. The template's
settings group headings are a `Heading level={3}` followed by a `Divider`
(`settings-sidebar/page.tsx:389-397`, heading and rule at `:390-393`).

## Reference

- `component List --props`, `header`: "Header content, associated with the list via aria-labelledby".
- The template's group shape is `VStack gap={0}` with `Heading` and `Divider`
  (`settings-sidebar/page.tsx:389-397`), which the Defaults panel matches in structure
  (`web/src/ConfigEditor.tsx:349-393`).

## Fix

Pending the answer below.

- **(a) adopt the template's group shape**: render the header as `Heading level={3}` with a `Divider` under it;
- **(b) keep** the `Text type="label"` header and accept the difference.

Note that (a) interacts with issue 96's closing divider, land them together and check the list's rule rhythm as a whole.

## Behaviour change

Yes for (a): the label grows into a heading and gains a rule under it.

## Verify

- Re-render at 1440×900 and compare the group heading with the template's group heading shape.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- The rendered template shot is the Personal info section, which has no group headings, so this comparison is
  source-cited, not pixel-to-pixel.
- Only 1440 was captured for the Inventory panel.

## Decision

Decided in the implementation pass (user delegated): Adopt the template group shape for the list
header as a Heading level 3 reading Current slots with count of maximum, above a Divider, keeping
the List aria-labelledby association. Land it with ticket 96 closing divider and check the rule
rhythm as one change, matching the Defaults panel group shape already in use.
