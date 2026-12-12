# 88: The nav heading sits flush with the selected pill instead of aligning with the list icons, 15px off the template

**What to build:** The Config nav heading aligns with the list icons, as the settings template's nav panel does.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Config
Source finding: Config-F12; config.md Rendered evidence D1
Pass: second

## Acceptance criteria

- [ ] At 1440x900 the heading's left edge sits about 15px right of the selected pill, and at 390x844 it aligns with the list icons. Proven by browser renders at both widths; no testid exists for the nav heading, so one would need adding.

## Problem

The nav heading is rendered with no inset of its own inside a `VStack` that carries `paddingBlock={4} paddingInline={3}`
(`web/src/ConfigEditor.tsx:223-226`). The template's nav panel insets its list by `--spacing-3`
(`settings-sidebar/page.tsx:62-65`) and its heading by a further `--spacing-4`
(`settings-sidebar/page.tsx:66-68`, applied at `:271`).

The render settles that the insets differ, at both widths:

- 1440: `app-config-1440.png` puts "Configuration" at x=312, flush with the selected pill's left edge (x=312), while
  `settings-sidebar-1440.png` puts "Account settings" at x=147 against a pill at x=132, a 15px offset.
- 390: `app-config-390.png` puts the heading at x=20 against list icons at x=33, while `settings-sidebar-390.png` puts it
  at x=35 against icons at x=33.

## Reference

- The app's form is the better one, props, where the template reaches for an inline `style` object
  (`settings-sidebar/page.tsx:51-68`), but the resulting inset differs from the frame.
- `component VStack --props` exposes `paddingInlineStart` on the spacing scale; `component Heading --props` has no padding
  prop and accepts `xstyle` only as a `stylex.create` value.

## Fix

Inset the heading by one more step than the list, keeping the file props-only (it currently imports no StyleX, no
`className` and no `style` prop, which is why its Styling result is `good`):

```tsx
<VStack paddingInlineStart={4}>
  <Heading level={2} accessibilityLevel={1}>
    Configuration
  </Heading>
</VStack>
```

at `web/src/ConfigEditor.tsx:224-226`. That reproduces the template's `--spacing-4` margin on top of the list's
`--spacing-3`. Do **not** reach for `xstyle` here: it would add the first `stylex.create` in this file and the
`built-astryx-purity` warning that spec decision 17 accepts only for Slots.

## Behaviour change

No behaviour change; the heading moves ~15px to the right at both widths.

## Verify

- Re-render at 1440×900 and 390×844 and confirm the heading's left edge sits ~15px right of the selected pill at 1440 and
  aligns with the list icons at 390, matching `settings-sidebar-1440.png` / `settings-sidebar-390.png`.

## Not verified

- The mapping from `--spacing-4` to the spacing scale was not measured against `docs spacing`; confirm the offset by
  measurement after the change rather than assuming 16px.
- The 390 detail view was never rendered, so only the nav view is covered at that width.
