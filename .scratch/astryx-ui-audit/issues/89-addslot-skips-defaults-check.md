# 89: `addSlot` skips the defaults check, so an out-of-range draft rides along with the add

**What to build:** Adding a slot is refused before the round trip when the defaults draft holds an out-of-range value, and the refusal names that field.

**Blocked by:** 76

**Status:** ready-for-agent

Severity: low
Screen: Config
Source finding: Config-F14
Pass: second

## Acceptance criteria

- [ ] With `99` typed into a bounds field and left unsaved, pressing `[data-testid="config-add-slot"]` refuses and names the defaults field. Proven by a browser run against the Config Destination.
- [ ] With ticket 76 applied, the same sequence adds the slot and leaves the typing unsaved. Proven by the same run.

## Problem

`addSlot` tests only the slot name, the duplicate and `MAX_SLOTS`, then returns `configWrite(config, defaults)`
(`web/src/config-editor-model.ts:68-98`). `handleAdd` calls it without checking `defaultsError` first
(`web/src/ConfigEditor.tsx:190-199`), so the client sends a document it already knows is wrong, and the operator learns
about it only from the server's reply.

## Reference

- `web/src/config-editor-model.ts:5-9`, "these checks mirror its messages so a typo is answered immediately… any edit
  that passes them is still validated again by `PUT /v1/config`". The server stays authoritative, so nothing invalid is
  stored; the client just wastes the round trip.
- `defaultsError` is the same check `handleSave` already runs (`web/src/ConfigEditor.tsx:163`).

## Fix

Call `defaultsError(draft)` in `handleAdd` before `addSlot` (`web/src/ConfigEditor.tsx:191`) and refuse with that message,
or perform the check inside `addSlot` and return the message as a refusal.

**Ordering:** issue 76 changes the add to build its body from the stored defaults, which makes this check unnecessary on
the add path. Apply this issue only if issue 76's second step is not taken; if both land, keep the check as a guard and
make sure it reads the draft the operator typed, not the stored defaults.

## Behaviour change

Yes, the refusal names the defaults field before the round trip instead of after it.

## Verify

- Type `99` into Roots without saving, then add a slot: the refusal names `defaults.roots`.
- With issue 76 applied, the same sequence adds the slot and leaves the Roots typing unsaved.

## Not verified

- No render of this path; the server's own validation was not exercised (no live pool, no browser run).
- `npm test` was not run, so the existing model tests for `addSlot` were not checked against the change.
