# 05: Move slot commands into the inspector

**What to build:** The slot inspector becomes the one place to act on a slot: start, stop,
drain and rotate, each with its own disabled reason, plus that slot's recent commands. The
row keeps one primary action and an overflow menu; the permanent action column and its
stacked reason text disappear.

**Blocked by:** 04.

**Status:** resolved

- [x] The inspector offers start, stop, drain and rotate, and each disabled control states
      why it is disabled. (Rotate is exit-scoped; see Comments.)
- [x] Start opens its prefilled popover from the inspector; stop asks for confirmation that
      names the slot; rotate states its one-change cost.
- [x] A command issued from the inspector shows `delivered` and then `acked` with the
      runner's own result, and the slot's desired state updates from the next snapshot.
- [x] The inspector lists that slot's recent commands with time, action, status and result.
- [x] Each row shows one primary action plus an overflow menu, revealed on hover and on
      keyboard focus; no row contains reason text.
- [x] The browser scenario stops a slot and sees the ack inside the inspector, then starts it
      and sees the dispatched result.

## Comments

- **Rotate interpretation (user-approved):** rotate is exit-scoped — its argument is an exit
  IP, there is no slot-level rotate command. The slot inspector therefore offers
  "Rotate an exit…", which opens Exits with the slot filter preset, plus the frozen
  one-change cost line. `CockpitShell` owns `exitFocus`; a rail click on Exits clears it.
- Row actions are quick shortcuts into the inspector: the primary action and overflow menu
  open the inspector with that command armed (start popover / stop confirmation / immediate
  drain), so the inspector remains the one action surface and no command UI is duplicated.
- Row action ids are `row-start-<slot>`, `row-stop-<slot>`, `row-drain-<slot>`; the
  canonical ids (`start-`, `stop-`, `drain-`, `confirm-start`, `confirm-stop`,
  `desired-`, `command-status-`) live only in the inspector.
- The compact `BottomSheet` is mounted only below the compact breakpoint, so its body never
  duplicates the docked inspector's test ids.
- The headless browser reports `hover: none`, so the row container also feeds its pointer
  state to `useContainerReveal` via `forceState: 'active'`; the CSS focus-within reveal is
  unchanged. The scenario proves hover and keyboard-focus reveal separately.
- Branch: `ticket/05-slot-commands-inspector`
- Commit: `1cc2dd4e`
- Checks: `npm run lint`; `npm test` (297 pass); `npm run e2e:browser` (pass); `npm --prefix
  web run build`; `cd web && npx astryx doctor --built dist` (26 pass, 0 warn).
- Screenshots: `/tmp/opencode/cockpit-ui-redo-notes/screens/05-inspector-desktop.png`,
  `05-inspector-narrow.png`, `05-inspector-focus.png`.
