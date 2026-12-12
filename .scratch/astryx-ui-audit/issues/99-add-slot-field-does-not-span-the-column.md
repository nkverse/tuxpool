# 99: The add-slot field is a fixed ~176px input with the button inline, where every field in the template's settings rows spans the row's full width

**What to build:** The add-slot field spans the content column, as every field in the template's settings rows does.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Config
Source finding: config.md Rendered evidence D8
Pass: second

## Acceptance criteria

- [ ] At 1440x900 `[data-testid="config-slot-input"]` spans the content column rather than stopping at about 176px. Proven by a browser render of the Config Destination.

## Problem

The add control is an `HStack` holding the `TextInput` and the `Button` (`web/src/ConfigEditor.tsx:265-282`). In
`app-config-1440.png` the input spans x536–711, 176px, inside an 890px content column, so the field stops well short of
the column while every field in the template's settings rows spans the row.

## Reference

- `component TextInput --props`, `width: SizeValue`: "Sizes the whole field (label, control, and status) so they stay
  aligned. Without a width the field can shrink with its row".
- The template's settings rows span the full row width (`settings-sidebar/page.tsx:123-197`).

## Fix

Pending the answer below.

- **(a) accept** it: an inline add control is not a row editor, and the context differs from the template's rows;
- **(b) let the field fill the column**, `width="100%"` on the `TextInput`, or a fill `StackItem` around it, so it spans
  the content column like the template's fields.

## Behaviour change

Yes for (b): the input widens to the column and the button moves with it.

## Verify

- Re-render at 1440×900 and measure the input's width against the content column.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question:** the context differs (an inline add control, not a row editor), so this may be accepted as is.
- The 390 add row was never rendered, so the wrap behaviour of the `HStack` at narrow widths is unmeasured.

## Decision

Decided in the implementation pass (user delegated): Wrap the add-slot TextInput in a fill StackItem
inside the existing HStack with the button unchanged, so the field fills the remaining content-
column width instead of shrinking to its content. No width prop is needed, and verify the phone-
width wrap still behaves.
