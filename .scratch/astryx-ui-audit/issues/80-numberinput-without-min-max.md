# 80: `NumberInput` never receives `min`/`max` from the shared bounds, so an out-of-range value stays in the field until Save

**What to build:** An out-of-range value in a Defaults bounds field is reported at the field, without waiting for Save.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Config
Source finding: Config-F4
Pass: second

## Acceptance criteria

- [ ] Typing `99` into a bounds field clamps it or marks the field's error status before Save. Proven by a browser run against the Config Destination; `[data-testid="config-default-hold-minutes"]` is one of the four fields and the other three have no fixed testid, so one would need adding.
- [ ] The description and the enforced range agree for all four fields. Proven by the same run.

## Problem

The four bounds rows render `NumberInput` with no `min` and no `max` (`web/src/ConfigEditor.tsx:380-390`). The shared
bounds reach the field only as prose, `description={boundsText(field)}` (`web/src/ConfigEditor.tsx:384`), and as a
`status` computed from the draft (`web/src/ConfigEditor.tsx:385`, `:126-129`). The values themselves live in
`FIELD_BOUNDS` (`web/src/validation-bounds.ts:28-33`) and are never handed to the component that can enforce them.

## Reference

- `component NumberInput --dense`, `min` / `max` are props, "out-of-range numbers clamp", and `onEntryErrorChange` reports
  a typed rejection (the doc's own parenthetical reads "kind 'outOfRange' (min > max)").
- `web/src/validation-bounds.ts:1-9`, the bounds are "the one set the cockpit shows and enforces", mirrored from
  `src/pool/config.ts`, so the three surfaces "can never drift apart".

## Fix

Pending the answer below.

- If clamping wins: add `min={FIELD_BOUNDS[field].min}` and `max={FIELD_BOUNDS[field].max}` to the `NumberInput` at
  `web/src/ConfigEditor.tsx:380`, keeping `status` for the server's own wording.
- If refusing wins: leave the props off and keep the field-level `status` from `fieldStatus`
  (`web/src/ConfigEditor.tsx:126-129`); consider making the description state the range as a sentence rather than `1–10`.

## Behaviour change

Yes, if clamped. Before: an out-of-range value stays in the field and is refused on Save through the panel banner. After:
the field clamps at its own bounds and reports at the field.

## Verify

- Type `99` into Roots: it clamps to 10 at the field (clamping) or the field shows its error status (refusing); Save is not
  needed to learn the value is wrong.
- Confirm the description and the enforced range agree for all four fields.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question:** clamping versus refusing is a product decision, and the server refuses
  (`web/src/validation-bounds.ts:5-8`). The findings file asks for a human ruling.
- No shot shows an expanded Defaults row, so the current in-field behaviour is source-read only; the 390 Defaults view was
  never rendered.
- `onEntryErrorChange`'s exact `outOfRange` semantics were not exercised; the doc's parenthetical is ambiguous.

## Decision

Decided in the implementation pass (user delegated): Clamp at the field by adding min and max from
FIELD_BOUNDS to the four Defaults NumberInputs, keeping the prose description and computed status
for server-offered draft values. This matches the Start form which already passes the same bounds.
