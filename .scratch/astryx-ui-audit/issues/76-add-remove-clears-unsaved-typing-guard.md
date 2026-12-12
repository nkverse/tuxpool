# 76: An accepted add or remove slot clears the unsaved-typing guard, so the next snapshot wipes typed defaults, and the write carries the unsaved draft

**What to build:** Typing into a Defaults row survives an accepted add or remove of a slot, and an add or remove writes the stored defaults rather than the unsaved draft.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: high
Screen: Config
Source finding: Config-F2
Pass: second

## Acceptance criteria

- [ ] Type into `[data-testid="config-default-country"]` without saving, add a slot through `[data-testid="config-slot-input"]` and `[data-testid="config-add-slot"]`, and after the next snapshot the typed value is still in the field and the stored `defaults.country` is unchanged. Proven by a browser run against the Config Destination.
- [ ] Repeat with a remove confirmed through `[data-testid="confirm-remove-slot"]`: the typed value survives. Proven by the same run.
- [ ] Saving the row is accepted, and typing left in other rows is not wiped by a later snapshot. Proven by the same run.

## Problem

Two symptoms of one cause: an inventory change treats the shared defaults draft as saved.

1. `dirty` is a single ref (`web/src/ConfigEditor.tsx:103`) and the snapshot effect replaces the draft whenever it is false
   (`web/src/ConfigEditor.tsx:110-114`). `persist` sets `dirty.current = false` on **every** accepted write
   (`web/src/ConfigEditor.tsx:150-152`), and `persist` is shared by three callers with different meanings: `handleSave`
   (`:170`), `handleAdd` (`:199`) and `handleRemove` (`:212`). So an accepted add or remove drops the guard, and the next
   snapshot silently replaces whatever the operator had typed into the Defaults rows.
2. The inventory bodies are built from the draft, not from the stored document: `addSlot(config, draft, slotName)`
   (`web/src/ConfigEditor.tsx:191` → `web/src/config-editor-model.ts:91-97`) and
   `removeSlot(config, draft, slot)` (`web/src/ConfigEditor.tsx:212` → `web/src/config-editor-model.ts:109-112`), both
   through `configWrite` (`web/src/config-editor-model.ts:39-53`). An accepted add therefore persists defaults the operator
   never saved.

## Reference

- The comment at `web/src/ConfigEditor.tsx:105-106` states the intent: "A new stored config replaces the draft only when
  the operator has not typed into it. An unchanged snapshot leaves unsaved typing alone."
- `configWrite` sends a complete replacement (`web/src/config-editor-model.ts:39-53`), so whatever defaults travel with the
  slots are stored.
- Spec decision 19: this is one of the three Config state bugs fixed in the second pass, each as its own commit.

## Fix

Own commit.

1. Delete `dirty.current = false` from `persist` (`web/src/ConfigEditor.tsx:150-152`); `persist` reports the outcome and
   touches nothing else.
2. Build the inventory bodies from the stored defaults: `addSlot(config, defaultsDraft(config), slotName)`
   (`web/src/ConfigEditor.tsx:191`) and `removeSlot(config, defaultsDraft(config), slot)` (`:212`).
3. In `handleSave` (`web/src/ConfigEditor.tsx:162-181`), after an accepted write, recompute the guard instead of clearing
   it blindly: set `dirty.current` from whether the draft still differs from `defaultsDraft(config)`. With issue 77's
   row-scoped write this keeps typing in rows that were not saved; without it, `dirty.current = false` in `handleSave`
   only.
4. `handleCancel` (`web/src/ConfigEditor.tsx:183-188`) already clears the guard, keep it.

## Behaviour change

Yes. Before: type a new Country, add a slot, and the next snapshot silently replaces the Country draft with the stored
value, and the add persists the typed Country on the way. After: the typed value survives until its own Save or Cancel,
and an add or remove writes the stored defaults.

## Verify

- Type into Country without saving, add a slot, wait for the next snapshot: the typed value is still in the expanded field
  and in the collapsed row's value, and the stored `defaults.country` is unchanged.
- Repeat with a remove: same result.
- Save the row: the write is accepted and the guard is recomputed; a later snapshot does not wipe typing in the other rows.

## Not verified

- No render shows this: no shot captures an add or remove followed by a snapshot while defaults typing is unsaved.
  `app-config-fresh-1440.png` is a one-slot capture of the same frame as `app-config-1440.png` and adds no evidence here.
- The behaviour is read from source; no browser run, no `npm test`, no `npm run lint`.
- The effect at `web/src/ConfigEditor.tsx:113` also clears `validationError` on every snapshot, see issue 78 before
  changing that line.
