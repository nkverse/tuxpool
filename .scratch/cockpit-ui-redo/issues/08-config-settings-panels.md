# 08: Rebuild Config as settings panels

**What to build:** Config becomes the shipped settings-panels page: an Inventory section and
a Defaults section behind one section navigator, editing in place, with Save and Cancel in a
toolbar and a toast when a save succeeds. Validation comes from the shared bounds shipped in
01, and errors look like errors.

**Blocked by:** 01, 03.

**Status:** resolved

- [x] Inventory and Defaults are separate panels reachable from the section navigator.
- [x] Adding a slot appends it, shows "waiting for supervisor" with a start-now action, and
      does not dispatch.
- [x] Removing a slot asks for confirmation that names it.
- [x] Country, roots, branch, hold minutes and max cycles edit in place.
- [x] Save persists the change and raises the template's toast; Cancel discards the draft.
- [x] Out-of-range input is rejected with a specific message, rendered as field status rather
      than bare supporting text.
- [x] Field descriptions and rejection messages both come from the shared bounds.

## Comments

- Branch: `ticket/08-config-settings`
- Implementation commit: `6df53b9c`; final merge of `feat/cockpit-ui-redo` (ticket 06 tip
  `93764da3`): `2459fc25`; all checks rerun after that merge.
- Frame: the Config destination is the shipped `settings-sidebar` template: `Layout` with the
  section navigator in `LayoutPanel` (`Inventory`, `Defaults`), `LayoutFooter` + `HStack` for
  Cancel/Save config, and the template's mobile master→detail `Toolbar` back row. The shell
  keeps the narrower Config content column; `CockpitShell.tsx` is untouched.
- Inventory: adding appends and saves the whole document without dispatch; the added slot
  appears on Slots as `waiting for supervisor` with `Start now`. Removing asks
  `Remove <slot>?` and only writes on confirm. Ids: `config-slot-input`, `config-add-slot`,
  `config-remove-<slot>`, `confirm-remove-slot`, `config-error`.
- Defaults: country, roots, branch, hold minutes and max cycles edit in place through the
  template's row pattern (collapsed value + Edit, expanded field); Save writes the whole
  document through `saveConfig` and raises the template toast with
  `data-testid="config-saved"` on its content ("Configuration saved"); Cancel reseeds the
  draft. Field descriptions and rejection messages come from `validation-bounds.ts`
  (`boundsText`/`boundsError`); an out-of-range value shows the server's exact message as
  field status plus the banner, never bare supporting text.
- Checks: `npm run lint` pass; `npm test` 297 pass; `npm run e2e:browser` pass (stop
  delivered → acked, start dispatched); `npm --prefix web run build` pass;
  `npx astryx doctor --built dist` pass 26, warn 0, fail 0; `npm run check:issues` pass.
- Browser evidence: `agent-browser` at 1280×900 and 700×800 proved the save toast
  (`config-saved` = "Configuration saved"), the out-of-range roots message, add-slot without
  dispatch (`stubDispatches = 0`, new row `waiting for supervisor` + `Start now`), and
  removal naming the slot. No console/page errors.
- Screenshots: `/tmp/opencode/cockpit-ui-redo-notes/screens/08-config-desktop.png`,
  `/tmp/opencode/cockpit-ui-redo-notes/screens/08-config-narrow.png`.
- Risk: at 1280×900 the shell currently stacks the seven totals and the `Cockpit` heading
  above every destination, so the settings footer sits at the bottom of the scroll region;
  ticket 04 owns that shell content seam. The Config layout itself is full height and keeps
  the template's narrower column.
