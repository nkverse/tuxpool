# 84: The row Edit control is a `Link href="#"` while the row Remove control is a `Button`

**What to build:** Nothing is built here: the row Edit control stays a `Link` while Remove stays a `Button`, and the difference is recorded as closed.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: medium
Screen: Config
Source finding: Config-F7
Pass: second

## Acceptance criteria

- [ ] No change is made to the row actions. Proven by the ticket's `Status: wontfix`.
- [ ] Both row actions still work: editing a row reaches its Save at `[data-testid="config-default-hold-minutes-save"]`, and removing a slot confirms through `[data-testid="confirm-remove-slot"]`. Proven by `npm run e2e:browser`.

## Problem

One Destination uses two controls for the same row-level job: the Defaults row action is
`<Link href="#" onClick={preventDefault…}>Edit</Link>` (`web/src/ConfigEditor.tsx:555-563`) while the Inventory row action
is `<Button label="Remove" variant="ghost" size="sm" … />` (`web/src/ConfigEditor.tsx:318-330`).

## Reference

- The shipped template does exactly this: `settings-sidebar/page.tsx:184-191` is the same `Link href="#"` with
  `preventDefault`, and `:135` uses a bare `Link href="#"` for read-only row actions. This is **not** a template violation.
- `component Link --dense`, "Use it for navigating between pages or to external URLs"; `component Button --dense`,
  "Button triggers an action when clicked". `docs principles` rule 8 and its "Hardcoded `<a>`" anti-pattern concern raw
  anchors, not Astryx `Link`, so no principles breach.
- Spec decision 2: the yardstick is the Astryx templates as shipped.

## Fix

None here. The template ships `Link` for the row action, and the template is the yardstick; departing from the frame the
user chose is a separate decision for the user, not one this audit makes.

If the user later chooses `Button` for Edit, the change is
`<Button label="Edit" variant="ghost" size="sm" onClick={onEdit} data-testid={`${editTestId}-edit`} />` in `SettingsRow`,
matching Remove.

The one measurable consequence that remains open, Remove's label ending 20px short of the row edge while Edit is flush,
is issue 95.

## Behaviour change

None from this issue. If the user later switches Edit to a `Button`: role `link` → `button`, no `href`, Ctrl/middle-click no
longer opens `#`, and `isDisabled={isSaving}` becomes available.

## Verify

Not applicable, closed. If the user reverses the decision, confirm in the accessibility tree that both row actions expose
the same role.

## Not verified

- The asymmetry is visible in the renders (`app-config-1440.png` against `app-config-defaults-1440.png`); see issue 95 for
  the measurement.
- No interaction test of Ctrl/middle-click on `href="#"` was run.
