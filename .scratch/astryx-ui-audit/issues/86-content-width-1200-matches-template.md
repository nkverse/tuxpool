# 86: `contentWidth={1200}` on a settings form contradicts `docs layout` but matches the template

**What to build:** Nothing is built here: the 1200px content cap matches the settings template, and the `docs layout` reading is recorded as closed.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: low
Screen: Config
Source finding: Config-F10
Pass: second

## Acceptance criteria

- [ ] No change is made to the Config content width. Proven by the ticket's `Status: wontfix`.
- [ ] Config still renders at the capped width, and `[data-testid="config-slot-input"]` still resolves. Proven by a browser render of the Config Destination.

## Problem

The Config `Layout` is capped at `contentWidth={1200}` (`web/src/ConfigEditor.tsx:428`) while the Defaults panel is a form
of five label/value rows (`web/src/ConfigEditor.tsx:349-393`) and the Inventory panel is a list
(`web/src/ConfigEditor.tsx:297-335`).

## Reference

- The template ships the same value: `settings-sidebar/page.tsx:333`.
- `docs layout` says the opposite, "text, forms and lists sit in a column capped by Layout contentWidth (640 for text and
  forms, 960 for mixed content)", and `docs layout/scaffold` says "A short form keeps its own 640 column even inside a
  wide template frame".
- This is a contradiction **inside Astryx**, the shipped template and the layout doc disagree, not a deviation by the
  app.

## Fix

None while the template is the yardstick (spec decision 2). If the user rules that the doc wins, change
`web/src/ConfigEditor.tsx:428` to `contentWidth={960}` or `{640}`.

## Behaviour change

None from this issue. If it is ever changed: the value/Edit rows stop stretching on very wide screens.

## Verify

Not applicable, closed. If it is ever changed, render at a viewport of 1600px or wider, where the cap actually bites.

## Not verified

- No viewport ≥1600px was rendered, so the cap's effect is unmeasured. Artefact A4 records that at 1440 the app's 300px
  rail (`web/src/CockpitShell.tsx:161`) leaves 1140px, so the cap never bites at that width.
- The template's own `contentWidth` cap did not reproduce in the template app either; spec decision 22 records the
  analogous `table-page` caveat.
