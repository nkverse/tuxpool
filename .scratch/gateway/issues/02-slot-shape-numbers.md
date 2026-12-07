# 02: Slot shape numbers

**What to build:** Every slot the pool starts uses the shape the pool can actually afford:
ten roots, ten branches, a thirty-minute hold, and an early rotation when fewer than seven
roots remain. Asking for more roots than a bucket's daily allowance is refused with a reason
that names the allowance, instead of being silently clamped or failing as "budget exhausted"
hours later.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `GET /v1/snapshot` reports the start defaults as roots 10, branch 10, hold 30,
      max cycles 500.
- [ ] Starting a slot with no arguments produces a run whose inputs and final report match
      those defaults.
- [ ] Saving a config with roots 11 returns a validation error that names the daily change
      allowance; roots 10 is accepted.
- [ ] A slot whose exits fall below seven roots ends its cycle early and reports the rotation
      reason.

Checks: `npm test`; `npm run verify:worker`.
