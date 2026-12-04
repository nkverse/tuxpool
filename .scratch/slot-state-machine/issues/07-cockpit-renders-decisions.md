# 07: The cockpit renders the server's decisions

**What to build:** The cockpit renders the snapshot's runtime state and accepted-actions list for every slot, and deletes its own action-permission rules. Labels, tones, enablement and disabled reasons all come from the server; every legacy state renders an equivalent picture, and the rotate dialog resolves its target from the snapshot.

**Blocked by:** 06

**Status:** resolved

## Context

After this wave the cockpit decides nothing about slot actions: it renders a label, a tone and a reason. `offline` disappears; its three meanings map to waiting for supervisor, `lost` and `stopped`. The browser scenario keeps its current identifiers because the table, the inspector and the dialogs keep their structure.

## Acceptance

- [x] No slot-action permission logic remains in the cockpit; enablement and disabled reasons come from the snapshot.
- [x] Waiting for supervisor, `building`, `holding`, `draining`, `stopping`, `stopped` and `lost` each render a distinct label and tone.
- [x] Every legacy state maps to an equivalent label, tone and action set, and `offline`'s three meanings no longer share one rendering.
- [x] The row and the inspector show how long a waiting slot has waited, from the published deadline.
- [x] The drain control is unavailable while draining, matching the server.
- [x] The rotate dialog resolves its target from the snapshot instead of holding a copied row.
- [x] The browser scenario passes with its existing identifiers unchanged.
- [x] No page or console errors during the scenario.

## Notes

The legacy phase projection from ticket 04 is removed here once nothing reads it.

## Comments

- Branch: `ticket/07-cockpit-renders-decisions`
- Commit: `93626860383da2c879e5900174414497aea208dc` (feat(cockpit): render the server's runtime state and accepted actions).
- Files: `packages/protocol/src/index.ts`, `src/edge/pool-object.ts`, `src/edge/pool-object.test.ts`, `scripts/edge-check.mts`, `scripts/cockpit-scenario.mts`, `web/src/{slot-table-model.ts,slot-table-model.test.ts,slot-controls-model.ts,slot-controls-model.test.ts,SlotControls.tsx,SlotTable.tsx,ExitTable.tsx}`.
- `npm run lint` — pass (typecheck, test typecheck, knip).
- `npm test` — pass, 417 tests, 0 failures.
- `npm run web:build` — pass.
- `npm run web:typecheck` — pass.
- `npm run check:issues` — pass, 8 tickets.
- `npm --prefix web run astryx -- doctor --built dist` — pass, 25 checks passed, 0 failed.
- Local edge check (`wrangler dev` 127.0.0.1:8797, `--persist-to .wrangler/edge07`, `--var POOL_DEADLINE_SCALE:0.02`, `--var POOL_TOKEN:dev-token`) — 61 checks passed.
- `npm run e2e:browser` — cockpit scenario passed (local, 19.3 s), identifiers unchanged, no page/console errors.
- Deviation: the local browser scenario now stores the default inventory through `PUT /v1/config` (removing and restoring `slot-1`) before seeding. Config defaults are a document, not intent, so `slot-1` had no server-published view; now the cockpit renders its label and actions from the snapshot instead of reconstructing them. No scenario identifier changed.
- Note: `SlotPhase` is kept only for the runner-facing `RunnerReport` and runner socket events; `SlotView.phase` and the pool's `legacyPhase` projection are deleted.
