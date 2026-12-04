# 06: The pool publishes the actions it would accept

**What to build:** For each slot, the snapshot publishes the actions the server would accept and, for each action it would refuse, the reason. The list and the reasons are derived from the same machine that enforces them, and the snapshot also carries the deadline for the runtime state so the cockpit can say how long a slot has waited.

**Blocked by:** 04

**Status:** resolved

## Context

The cockpit decides action availability for itself today and already disagrees with the server about a second drain. After this wave the server publishes a decision and the cockpit renders it.

## Acceptance

- [x] The snapshot carries, per slot, the accepted actions and a reason for every refused action.
- [x] Accepted actions and reasons come from the machine's transition rules; no second permission table exists.
- [x] A draining slot refuses a second drain; a connected slot refuses start; a slot with no allowance refuses rotate.
- [x] The deadline published for a runtime state matches the single deadline table.
- [x] The local edge checks assert the action list and reasons for connected, draining, stopped and `lost` slots.
- [x] Desired state and the existing snapshot fields are unchanged.

## Notes

If an action list can be computed anywhere except from the machine's transitions, the drift has simply moved. Keep one source.

## Comments

- Branch: `ticket/06-published-actions`
- Commit: `c79b4806` (feat(protocol): publish slot actions, label, tone and deadline window).
- Files: `packages/protocol/src/{index,deadlines,presentation}.ts`, `packages/protocol/src/presentation.test.ts`, `packages/protocol/src/machines/slot.ts`, `src/edge/pool-object.ts`, `scripts/edge-check.mts`, `web/src/slot-table-model.ts`, `web/src/slot-table-model.test.ts`.
- `npm run lint` — pass (typecheck, test typecheck, knip).
- `npm test` — pass, 425 tests, 0 failures (3 new presentation/deadline tests; `slotActions` reasons were already covered).
- `npm run web:build` — pass.
- `npm run check:issues` — pass, 8 tickets.
- Local edge check (`wrangler dev` on 127.0.0.1:8791, `--persist-to .wrangler/edge06`, `--var POOL_DEADLINE_SCALE:0.02`) — 61 checks passed, including connected holding, draining, stopped/no-view, lost, allowance-0 actions and the 3_600 ms awaiting window.
- `npm run e2e:browser` — cockpit scenario passed (local, 19.5 s); the cockpit still renders from existing fields.
- Deviation: `runtimeDeadlineMs(runtime, scale)` returns the table window for `awaiting-supervisor`; the pool publishes `null` when the machine's `deadlineAt` is null, because an added slot waits without a runner expected. Holding, stopped and lost publish `null` in both places.
- Note: the client fallback in `deriveSlotRows` publishes `actions: []` because it is a placeholder for a configured slot the server has not sent a view for; the pool always publishes the full four-action list, including for no-view slots. Rendering stays with ticket 07.

