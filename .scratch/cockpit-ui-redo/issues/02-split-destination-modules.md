# 02: Split the cockpit into per-destination modules

**What to build:** A prefactor with no visual change. The cockpit's hand-composed shell,
login screen, pool totals and four destination bodies each get their own module, so the
rewrite tickets that follow each own one file instead of all editing the same one. This is
"make the change easy, then make the easy change".

**Blocked by:** None (can start immediately). Runs in parallel with 01; the two touch
different areas.

**Status:** resolved

- [x] The signed-in shell, the login screen, the pool totals and each of the four
      destinations are separate modules with the same public behaviour as today.
- [x] The rendered UI is pixel-identical to the current build at desktop width — same
      top bar, same tab strip, same tables.
- [x] The existing browser scenario passes unchanged, with the same test identifiers.
- [x] Unit tests and both typechecks pass.

## Comments

- Branch: `ticket/02-split-destinations`
- Commit: `79dc7761` (split); merged `feat/cockpit-ui-redo` — already up to date.
- New modules: `web/src/CockpitShell.tsx`, `web/src/LoginScreen.tsx`,
  `web/src/PoolTotals.tsx`, `web/src/SlotsDestination.tsx`,
  `web/src/ExitsDestination.tsx`, `web/src/CommandsDestination.tsx`,
  `web/src/ConfigDestination.tsx`. `web/src/App.tsx` is now the small session entry.
- `npm run lint` — pass.
- `npm test` — 293 pass, 0 fail.
- `npm run e2e:browser` — cockpit scenario passed; test ids unchanged.
- `npm --prefix web run build` — pass.
- `npm --prefix web run astryx -- doctor --built dist` — pass: 26, fail: 0.
