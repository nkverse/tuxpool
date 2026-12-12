# 82: The save toast replaces its content with a layout that has no dismiss control

**What to build:** The save toast can be closed by hand, and still reports the save.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Config
Source finding: Config-F9
Pass: second

## Acceptance criteria

- [ ] After saving a Defaults row the toast shows a close control, and `[data-testid="config-saved"]` still resolves to the text `Configuration saved`. Proven by `npm run e2e:browser`.

## Problem

The row-save toast uses `renderContent` (`web/src/ConfigEditor.tsx:174-180`) only to attach `data-testid="config-saved"`.
`renderContent` replaces the whole card with the caller's layout, so the toast loses the standard close control. The other
two toasts on the same screen pass a plain `body` and keep it (`web/src/ConfigEditor.tsx:203-206`, `:216-219`).

## Reference

- `hook useToast` (0.7.17), `renderContent?: (toast) => ReactNode` "replaces the content of the card with your own
  layout… **Your layout must include the control that closes the toast**"; `body: ReactNode` already accepts a node.
- The acceptance scenario reads the toast through that test id: `scripts/cockpit-scenario.mts:1680-1689` waits for
  `[data-testid="config-saved"]` and asserts its text is `Configuration saved`.

## Fix

```tsx
showToast({
  body: <Text data-testid="config-saved">Configuration saved</Text>,
  uniqueID: "config-row-save",
});
```

at `web/src/ConfigEditor.tsx:174-180`, matching the other two toasts. Keep the test id and the exact text, the scenario
asserts both.

## Behaviour change

Yes. Before: the save toast auto-hides after 5s but cannot be closed by hand. After: it keeps the standard close control.

## Verify

- Save a Defaults row and confirm the toast shows the close control and that `[data-testid="config-saved"]` still resolves
  to the text `Configuration saved` (`scripts/cockpit-scenario.mts:1680-1689`).

## Not verified

- The save toast was never rendered in the render pass (no shot), and `npm run e2e:browser` was not run.
- Whether anything else in the app reads `renderContent` on this toast was checked only by grep for the test id.
