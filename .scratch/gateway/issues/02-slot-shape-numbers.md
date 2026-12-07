# 02: Slot shape numbers

**What to build:** Every slot the pool starts uses the shape the pool can actually afford:
ten roots, ten branches, a thirty-minute hold, and an early rotation when fewer than seven
roots remain. Asking for more roots than a bucket's daily allowance is refused with a reason
that names the allowance, instead of being silently clamped or failing as "budget exhausted"
hours later.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] `GET /v1/snapshot` reports the start defaults as roots 10, branch 10, hold 30,
      max cycles 500.
- [x] Starting a slot with no arguments produces a run whose inputs and final report match
      those defaults.
- [x] Saving a config with roots 11 returns a validation error that names the daily change
      allowance; roots 10 is accepted.
- [x] A slot whose exits fall below seven roots ends its cycle early and reports the rotation
      reason.

Checks: `npm test`; `npm run verify:worker`.

## Comments

- Branch: `ticket/02-slot-shape-numbers`
- Commit: `7e874922`
- Numbers live in `defaultPoolConfig`, the `slot.yml` inputs, `scripts/runner.mts`, the runner
  library defaults and the web bounds mirror, so "no arguments" is one shape everywhere.
- `DAILY_ROOT_CHANGES = 10` (in `src/limits.ts`) caps config and start `roots` with
  `roots must not exceed the 10 changes a bucket has per day`. `MAX_ROOTS = 20` is untouched:
  it remains the forest growth ceiling for the tree builder and runner loop.
- `rotateBelowFor` defaults to seven, capped by the configured roots when the operator asked
  for fewer than seven; the pure rotation test proves 6 leasable rotates and 7 holds.
- `npm test`: 609 pass, 0 fail. `npm run verify:worker`: 69 checks passed, including the
  default snapshot/config, the roots-11 refusal and the roots-10 start. `npm run lint`: clean.
