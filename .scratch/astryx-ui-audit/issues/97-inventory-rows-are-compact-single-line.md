# 97: Inventory rows are single-line compact rows (37px pitch) where the template's settings rows are two-line (73px)

**What to build:** Inventory rows use the same row density as the Defaults rows, or the compact density is documented as content-driven.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: low
Screen: Config
Source finding: config.md Rendered evidence D6
Pass: second

## Acceptance criteria

- [ ] At 1440x900 the Inventory row pitch matches the decided density: 37px today, or about 73px if the two-line density is adopted. Proven by a browser render of the Config Destination.

## Problem

The slot list asks for `density="compact"` (`web/src/ConfigEditor.tsx:298`). In `app-config-1440.png` the slot labels sit
at y244 / y281 / y318 with dividers at y268 and y305, a 37px pitch, while `settings-sidebar-1440.png` pairs its rows at
y88+110 and y161+183 with dividers at y140 and y213, a 73px pitch.

The difference is content-driven: a slot name has no second value line, where the template's rows carry a label over a
value.

## Reference

- `component List --props`, `density: 'compact' | 'balanced' | 'spacious'`, default `'balanced'`.
- Not a theme effect: `List` is not one of the two component scopes the theme overrides
  (`web/src/themes/tuxpool/tuxpool.js:467-511`).
- No spec, glossary or comment claims the compact density, so it is not app-intentional, but a reviewer may accept it as
  content.

## Fix

Pending the answer below.

- **(a) accept** it as content-driven and close this issue;
- **(b) give each row a second line** (for example the slot's state) and use the template's density, so Inventory and
  Defaults rows share one rhythm.

## Behaviour change

Yes for (b): rows grow from a 37px to a ~73px pitch, so fewer slots fit on screen.

## Verify

- Re-render and compare the Inventory row pitch with the Defaults row pitch (73px in
  `app-config-defaults-1440.png`).

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question:** a reviewer may accept this as content; the audit records it as a deviation, not a defect.
- Only 1440 was captured; the 390 Inventory view was never rendered.

## Decision

Decided in the implementation pass (user delegated): No change will be made: accept density compact
on inventory rows as content-driven. Defaults rows are two-line because they carry label plus value
and description, while an inventory row carries one slot name plus Remove and up to fifty rows must
fit the panel, and inventing a second line would mix Slots runtime data into the config list.
