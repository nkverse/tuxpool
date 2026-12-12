# 77: A row's Save writes the whole defaults draft, so it can refuse on a collapsed row that shows no error

**What to build:** Saving a Defaults row validates and writes only that row, so a refusal can only name the row the operator has open.

**Blocked by:** 76

**Status:** ready-for-agent

Severity: high
Screen: Config
Source finding: Config-F1
Pass: second

## Acceptance criteria

- [ ] Expanding Roots, typing `99` and pressing Save refuses with a message naming `defaults.roots`, shown on the row that is open. Proven by a browser run against the Config Destination; `[data-testid="config-default-hold-minutes-save"]` is the sibling row's Save and the Roots row has no fixed testid, so one would need adding.
- [ ] With Roots holding an unsaved out-of-range value, saving Country is accepted and the Roots draft survives the next snapshot. Proven by the same run.
- [ ] No collapsed row can be named by a refusal, and a server refusal still shows in `[data-testid="config-error"]`. Proven by the same run.

## Problem

Every row in the Defaults panel calls the same `handleSave` (`web/src/ConfigEditor.tsx:356` for Country, `:377` for the four
bounds rows). `handleSave` validates the whole draft (`defaultsError(draft)`, `web/src/ConfigEditor.tsx:163`) and writes the
whole draft (`configWrite(config, draft)`, `web/src/ConfigEditor.tsx:170`), so a Save pressed inside one row can be refused
by a different row's value. `defaultsError` returns the first out-of-range field in `FIELD_ORDER`
(`web/src/config-editor-model.ts:60-62` → `web/src/validation-bounds.ts:60-86`), so the message can name a field the operator
is not looking at.

Nothing marks the row that caused it. `fieldStatus` is passed only to the expanded `NumberInput`
(`web/src/ConfigEditor.tsx:126-129`, `:385`), and a collapsed row renders a label and a value and nothing else
(`web/src/ConfigEditor.tsx:543-564`). The refusal appears once, in the panel banner (`web/src/ConfigEditor.tsx:348`).

## Reference

- The shipped template keeps each row independent: its `ExpandableRow` `onSave` only closes the row
  (`settings-sidebar/page.tsx:152-197`, `:516-534`).
- The component's own doc comment claims the same contract, "each row saves itself, so there is no page-level footer"
  (`web/src/ConfigEditor.tsx:81-82`).
- The model doc says a refused edit "writes nothing" (`web/src/config-editor-model.ts:5-9`).
- Spec decision 19: this is one of the three Config state bugs fixed in the second pass, each as its own commit.

## Fix

Scope the write to the row that was saved. Own commit.

1. Pass the row's field key into `handleSave`: `SettingsRow` takes an `onSave(field)` callback; Country passes `"country"`
   (`web/src/ConfigEditor.tsx:356`) and the bounds rows pass `field` (`web/src/ConfigEditor.tsx:377`).
2. Validate only that field. For a bounds field use `boundsError("defaults", { [field]: draft[field] })`
   (`web/src/validation-bounds.ts:60-86`; `boundsError` is already imported at `web/src/ConfigEditor.tsx:46` and used by
   `fieldStatus` at `:127`). Country has no client bounds; the server owns it.
3. Write only that field: `configWrite(config, { ...defaultsDraft(config), [field]: draft[field] })`, so the other four
   fields travel as stored, not as typed.
4. Keep the banner at `web/src/ConfigEditor.tsx:348` for the server's reply; a client refusal can now only name the row the
   operator is editing.
5. Land issue 76's change with it, or an accepted add/remove will still persist the unsaved values of the other rows
   (`web/src/ConfigEditor.tsx:191`, `:212`).

## Behaviour change

Yes. Before: expanding Country, typing a value and pressing Save can refuse with "defaults.roots must be an integer between
1 and 10" while the collapsed Roots row shows no error, and an accepted Save persists every typed field. After: Save
validates and writes only the expanded row, a refusal can only name that row, and typing left in other rows stays unsaved in
the draft until its own Save or Cancel.

## Verify

- Expand Roots, type `99`, press Save: the refusal names `defaults.roots`, and it appears on the row that is open.
- Expand Country, type `de`, press Save while Roots still holds an unsaved out-of-range value: the save is accepted for
  Country, and the Roots draft survives the next snapshot (with issue 76).
- Confirm no collapsed row can be named by a refusal, and that the panel banner still carries a server refusal.

## Not verified

- **The render could not show this.** No shot captures a Defaults Save refusal: `app-config-defaults-1440.png` shows all
  five rows collapsed with no error anywhere, which is the normal state, and the refusal shot
  `app-config-error-1440.png` is an Inventory add, not a defaults save.
- The findings file asks for human verification of whether one shared draft is intended, given the comment at
  `web/src/ConfigEditor.tsx:81-82`. This issue answers it from that comment and the template in favour of per-row saving.
  If a human rules for one shared draft instead, use the alternative fix: keep `configWrite(config, draft)` and mark the
  refusing collapsed row, render its `boundsError` result as a `StatusDot variant="error"` or `Text color="error"` beside
  the value at `web/src/ConfigEditor.tsx:550-552`, and name the row label in the banner title at `:348`.
- No browser run, no `npm test`, no `npm run lint`; the behaviour is read from source.
