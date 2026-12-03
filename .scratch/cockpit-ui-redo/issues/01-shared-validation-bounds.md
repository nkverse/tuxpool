# 01: One source of truth for validation bounds

**What to build:** The slot start popover and the config editor stop restating the same
roots, branch, hold-minutes and max-cycles ranges. Both read one shared set of bounds, so a
field description, an input limit and a rejection message can never disagree. Operator-visible
behaviour is unchanged.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Both the start popover and the config panels render their field descriptions from the
      shared bounds rather than literal strings.
- [x] Values outside the shared bounds are rejected with the same messages as today.
- [x] The existing pure model test for this decision logic covers the shared bounds and
      passes.
- [x] No user-visible change to any form, popover or panel.

## Comments

- Branch: `ticket/01-bounds`
- Commit: `e11e6774`; merged `feat/cockpit-ui-redo` — already up to date.
- New module: `web/src/validation-bounds.ts`, holding roots/branch/hold-minutes/max-cycles
  bounds plus the description and server-matching range-message builders.
- `config-editor-model.ts` gains `defaultsError`, used by `ConfigEditor` before a save so a
  refused value shows the server's exact message. `ConfigEditor` descriptions and
  `SlotControls` start-popover limits read the same bounds. No visual change.
- `npm run lint` — pass.
- `npm test` — 297 pass, 0 fail.
- `npm run e2e:browser` — cockpit scenario passed; test ids unchanged.
- `npm --prefix web run build` — pass.
- `npm --prefix web run astryx -- doctor --built dist` — pass: 26, fail: 0. (Run from `web`;
  `--built web/dist` resolves to `web/web/dist` and reports no build.)

