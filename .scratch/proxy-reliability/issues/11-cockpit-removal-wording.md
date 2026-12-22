# 11: Cockpit Slot removal describes permanent removal and run cancellation

**What to build:** The cockpit Config editor Remove dialog and its success toast describe what the server now does: the Slot is permanently removed from inventory and its Snapshot row disappears, an attached Runner is stopped, and its queued or running GitHub workflow run is cancelled. The operator can remove a Slot through `confirm-remove-slot`, see the Slot row disappear, add the Slot back, and start it again.

**Blocked by:** 08, 09

**Status:** resolved

- [x] The Remove dialog opened from `config-remove-<slot>` and confirmed through `confirm-remove-slot` states that removal is permanent, that a connected Runner is stopped, and that the Slot's workflow run is cancelled.
- [x] The success toast after removal uses the same permanent-removal wording and no longer says the Slot stays stopped across supervisor cycles.
- [x] After removal the Slot row disappears from the Slots table and the Config editor without a reload.
- [x] The removed Slot can be added back through `config-add-slot`, saved, and started through its Slot start control.
- [x] Existing Config editor tests still pass with the updated wording, and `npm test`, `npm run lint`, and the Astryx doctor on built web output pass.


## Comments

- 2026-12-22: Implemented on branch `proxy-reliability/11-cockpit-removal-wording` at `8073ba40`, merged into `proxy-reliability-integration`. Remove dialog and toast now state permanent removal, disappearing Snapshot row, Runner stop and workflow run cancellation, with model tests for the wording. Checks: `npm test` (1072 pass), `npm run lint`, `npm run web:build` and `astryx doctor --built dist` passed.
