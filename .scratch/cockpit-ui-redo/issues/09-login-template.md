# 09: Rebuild Login from the login template

**What to build:** The signed-out screen is the shipped login card: the Tuxpool mark and
heading, one supporting line, a single password-type token field, one primary button, and the
template's inline error. An ended session shows its notice as a banner on that card. No social
buttons, divider, signup link or terms block.

**Blocked by:** 02.

**Status:** resolved

- [x] The login screen renders the login template's card at its shipped width with the
      template's spacing.
- [x] A wrong token produces the inline error and never echoes the submitted value.
- [x] An ended session lands on the card with an explanatory banner.
- [x] A valid token enters the cockpit, and a page reload keeps the session.
- [x] The screen contains no social login, "continue with" divider, signup link or terms
      block.
- [x] The browser scenario logs in with the same field and submit identifiers.


## Comments

- Branch: `ticket/09-login-template`
- Commit: `aa1768af`
- Rebuilt `web/src/LoginScreen.tsx` from the Basic Login template: Tuxpool mark above one
  Card capped at 400 units, logo/heading/card gaps and `padding={8}` kept. One password
  token field, one primary button, the template's `Banner` for a rejected token and the
  ended-session notice. No social login, divider, signup link or terms block.
- `web/src/CockpitShell.tsx` wrapper now stretches to full height so the template's
  `Center` can center the card vertically. No session or auth code changed.
- Test ids `login-token` and `login-submit` unchanged; `scripts/cockpit-scenario.mts`
  unchanged.
- `npm run lint` — pass.
- `npm test` — 297 pass, 0 fail.
- `npm run e2e:browser` — cockpit scenario passed; login, tables, stop/ack and start.
- `npm --prefix web run build` — pass.
- `cd web && npx astryx doctor --built dist` — pass: 26, warn: 0, fail: 0.
- Screenshots: `/tmp/opencode/cockpit-ui-redo-notes/screens/09-login-desktop.png`,
  `/tmp/opencode/cockpit-ui-redo-notes/screens/09-login-narrow.png`.
