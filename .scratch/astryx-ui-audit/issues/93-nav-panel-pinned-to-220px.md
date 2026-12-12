# 93: The nav column is pinned to `width={220}` where the template lets the panel size to its content

**What to build:** The Config nav column sizes to its longest label instead of being pinned to 220px.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Config
Source finding: config.md Rendered evidence D2
Pass: second

## Acceptance criteria

- [ ] At 1440x900 the nav panel sizes to its content, the selected pill keeps its insets, and no nav label wraps. Proven by a browser render of the Destination opened through `[data-testid="destination-config"]`.

## Problem

The wide frame pins the section navigator to 220px (`web/src/ConfigEditor.tsx:434`), where the template ships no `width`
at all (`settings-sidebar/page.tsx:337`) and lets the panel follow its longest label.

Measured in `app-config-1440.png` against `settings-sidebar-1440.png`: the app's panel spans x300–518 (219px plus the
divider) while the template's spans x120–356 (237px, set by "Languages & currency"). This is not a theme effect,
`web/src/themes/tuxpool/tuxpool.js:467-511` overrides only the `section` and `table-row` scopes.

## Reference

- `component LayoutPanel --props`, `width: number | string` is optional; without it the panel sizes to its content.
- Spec decision 2: the app should look as if it were scaffolded from the template with only the content replaced.

## Fix

Drop `width={220}` from the `LayoutPanel` at `web/src/ConfigEditor.tsx:434`.

## Behaviour change

Yes, the nav column's width follows its content instead of being fixed at 220px.

## Verify

- Re-render at 1440×900 and confirm the panel sizes to its content, that the selected pill keeps its 12px / 13px insets
  (pill x312–506 against panel 300–518 today) and that no nav label wraps.

## Not verified

- Only the 1440 and 390 nav views were captured; the 390 detail view renders no panel and was never rendered.
- With the app's shorter labels ("Inventory", "Defaults") a content-sized panel may land narrower than the template's
  237px, measure after the change rather than expecting the template's number.
