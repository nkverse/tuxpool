# 09: Auto-slot operator controls and auto-spawn suppression

**What to build:** Auto slots are controllable like any Slot while alive: the operator may rotate, drain or stop them through the existing Slot controls and commands. Auto slot names are accepted by operator commands, workflow dispatch, manifest and report handling, and cleanup paths without relaxing validation of operator-declared slot names. Operator stop or drain of an auto slot removes or drains that slot and sets an auto-spawn suppression so no new auto slot is created in its place. While suppressed, other live auto slots are not removed solely because of the suppression. Suppression clears when auto-spawn is toggled off and back on or when maximum total slots changes, after which auto-spawn reconciliation runs again. Auto slots remain absent from operator config inventory throughout.

**Blocked by:** 08 (Auto slot runtime and seed-gated auto-spawn)

**Status:** ready-for-agent

**Checks:** `npm test`, `npm run verify:worker`, `npm run e2e:browser`

- [ ] An auto slot row exposes working rotate, drain and stop controls, and the Pool accepts those commands for an `auto-<n>` slot while still refusing invalid declared slot names.
- [ ] Operator stop or drain of an auto slot drains or removes it and records suppression with a named reason; the Pool creates no replacement while suppressed, and other live auto slots remain untouched.
- [ ] Toggling auto-spawn off and on, or changing maximum total slots, clears suppression and lets reconciliation create auto slots again.
- [ ] Auto slots never appear in `config.slots` after any control, suppression or reconciliation action.
- [ ] The named checks pass: `npm test`, `npm run verify:worker`, `npm run e2e:browser`.
