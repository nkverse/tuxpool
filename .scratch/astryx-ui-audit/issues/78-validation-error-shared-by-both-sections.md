# 78: One `validationError` state serves both panels, so a slot-name refusal reappears as the Defaults banner

**What to build:** A refusal stays in the panel that produced it, so switching sections never shows another panel's error.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: high
Screen: Config
Source finding: Config-F3
Pass: second

## Acceptance criteria

- [ ] Typing `Slot-10` into `[data-testid="config-slot-input"]` and pressing `[data-testid="config-add-slot"]` shows the refusal in Inventory, and switching to Defaults shows no banner. Proven by a browser run against the Config Destination.
- [ ] A refused Defaults save shows in `[data-testid="config-error"]`, and switching to Inventory shows no banner there. Proven by the same run.

## Problem

`validationError` is a single string (`web/src/ConfigEditor.tsx:99`). It is set by `handleSave`
(`web/src/ConfigEditor.tsx:165`, a Defaults refusal) and by `handleAdd` (`web/src/ConfigEditor.tsx:193`, an Inventory
refusal), and it is read by both panels: the Inventory banner (`web/src/ConfigEditor.tsx:283-287`) and the Defaults banner
(`web/src/ConfigEditor.tsx:348`). Only one panel is mounted at a time (`web/src/ConfigEditor.tsx:464-465`), and
`selectSection` does not clear the state (`web/src/ConfigEditor.tsx:116-119`). So a refused slot name stays armed, and the
next section switch shows it as the Defaults banner, a refusal for a field that panel does not contain.

The request-error half of each banner is already per-request (`requestErrorText(addRequest.state)`,
`requestErrorText(removeRequest.state)`, `requestErrorText(saveRequest.state)`); only the validation half is shared.

## Reference

- `web/src/config-editor-model.ts:64-67`, refusals "use the server's wording so the operator sees one vocabulary
  whichever layer caught the typo". The wording is right; the placement is not.
- Spec decision 19: this is one of the three Config state bugs fixed in the second pass, each as its own commit.

## Fix

Hold the message with the section that produced it. Own commit.

```ts
const [validationError, setValidationError] = useState<
  { section: SectionLabel; message: string } | null
>(null);
```

- `handleSave` sets `{ section: "Defaults", message: invalid }` (`web/src/ConfigEditor.tsx:165`); `handleAdd` sets
  `{ section: "Inventory", message: change.message }` (`:193`).
- The Inventory banner reads `validationError?.section === "Inventory" ? validationError.message : null`
  (`web/src/ConfigEditor.tsx:283-287`); the Defaults banner reads the Defaults branch (`:348`).
- Clear it in `selectSection` (`web/src/ConfigEditor.tsx:116-119`) and keep the clear in the snapshot effect (`:113`).
- Issue 93 moves the Inventory client refusal onto the add field; keep this scoped state for the Defaults refusal and for
  anything the banner still carries.

## Behaviour change

Yes. Before: a refused slot name in Inventory reappears as the Defaults banner after switching section. After: each refusal
stays in the panel that produced it.

## Verify

- Type `Slot-10` in Inventory and press Add: the refusal shows in Inventory; switch to Defaults, no banner.
- Refuse a Defaults save, then switch to Inventory, no banner there.

## Not verified

- **The render could not show this.** `app-config-error-1440.png` shows the banner correctly inside the Inventory panel;
  no shot switches to Defaults after a refusal, so the cross-panel leak itself is unseen. The defect is read from source.
- No browser run, no `npm test`, no `npm run lint`.
