# 10: Extend browser acceptance to the rebuilt cockpit

**What to build:** The existing browser scenario, which already drives the real worker over
HTTP and WebSocket, is extended to walk the new UI end to end: sidebar navigation, the slot
inspector, a stop that reaches `acked`, a start that dispatches, a config save, and the
narrow-width drawer. This is the acceptance gate for the whole redo.

**Blocked by:** 03, 04, 05, 06, 07, 08, 09.

**Status:** resolved

- [x] The scenario logs in and reaches Slots, Exits, Commands and Config through the sidebar.
- [x] It asserts the slot and exit tables render from live data.
- [x] It opens a slot inspector, issues stop, and sees `delivered` then `acked` inside the
      inspector.
- [x] It confirms the stopped desired state, then starts the slot and sees the dispatched
      result and the GitHub stub receiving a dispatch.
- [x] It changes a default in Config, saves, and sees the save acknowledged.
- [x] It repeats the navigation at a width below the template breakpoint and reaches every
      destination from the drawer.
- [x] The run ends with no page error and no console error at either width.
- [x] The Astryx doctor reports no warnings on the built output.
- [x] Desktop and narrow-width screenshots are captured for operator review before redeploy.

## Comments

- Branch: `ticket/10-browser-acceptance`
- Commit: `9a780f8e` (scenario; this ticket file follows in a separate commit)
- `scripts/cockpit-scenario.mts` only; no UI component changed.
- New steps, all through observable surfaces:
  - **Commands content:** after stop/start, opens Commands and asserts the rows carry the
    recent `stop` with `acked` + `stopped by scenario` and the recent `start` with
    `workflow dispatched`, each with an `HH:MM:SS` time, slot, `ui` issuer and status.
  - **Config save (local only):** Config → Defaults → Hold minutes `Edit` → fills `61`
    (commits with Enter) → `Save config` → asserts the `Configuration saved` toast
    (`config-saved`).
  - **Narrow drawer:** at `700×800` opens the existing `mobile-nav-toggle`, waits for the
    slide-in, waits for the dialog to close after each press, and reopens it for Slots,
    Exits, Commands and Config. Asserts `slot-row-slot-0`, `exit-row-*`, `command-status`
    and `config-save` (Config selects Defaults first). Drawer presses are scoped to the open
    dialog because the inline rail is also in the DOM.
  - **Console/page errors:** `assertConsoleClean()` runs after the narrow pass and again at
    the end at desktop width.
  - **Screenshots:** `10-desktop.png` after the config save; `10-narrow-drawer.png` with the
    drawer fully open. A small PNG check (inflate + non-zero pixel share) fails the run if
    either image is blank.
- Production mode: no config mutation. It asserts the Config destination, `config-save`,
  Defaults and the Hold minutes row render, then skips the edit. The rest of production
  behaviour is unchanged; the pre-existing `slot-1` row-shortcut assertion still requires
  that slot in the pool.
- Checks:
  - `npm run lint` — pass (typecheck, test tsconfig, knip).
  - `npm test` — 297 pass, 0 fail.
  - `npm run e2e:browser` — local scenario passed (18.0s), including the new steps.
  - `npm run check:issues` — pass.
  - `npm --prefix web run build` — pass.
  - `cd web && npx astryx doctor --built dist` — 26 pass, 0 warn, 0 fail.
- Screenshots:
  `/tmp/opencode/cockpit-ui-redo-notes/screens/10-desktop.png`,
  `/tmp/opencode/cockpit-ui-redo-notes/screens/10-narrow-drawer.png`.
- Existing `SCREENSHOT` output and cleanup/teardown are unchanged; no ports, wrangler, vite
  or browser sessions left running.
