# 01: Adopt the cockpit scaffold and a green baseline

**What to build:** Track the cockpit workspace that already exists on disk, exactly as the template shipped it, and make the repository's checks run automatically. Do not change the template frame, theme or page content. A clean checkout must build the shell, and every later ticket must be able to prove itself against a real GitHub check.

**Blocked by:** None (can start immediately).

Status: resolved

- [ ] Git tracks the `web/` workspace (shell-top-nav scaffold, neutral theme in dark mode, StyleX compiler config, generated agent docs), the root `web:*` scripts and the agent docs. `web/dist/` and `node_modules/` stay ignored.
- [ ] A clean checkout installs both workspaces and runs the unit tests, the node typecheck, the web typecheck and the web build with no errors.
- [ ] The Astryx doctor reports no warnings.
- [ ] `npm run web:dev` shows the shipped top-nav shell unchanged.
- [ ] A GitHub Actions check workflow runs the install, test, typecheck, web build and Astryx doctor on every push and pull request, so "CI is green" is a real gate rather than an assumption.
- [ ] All GitHub checks are green on the pushed branch before hand-off.

## Comments

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/01-adopt-cockpit-scaffold` @ `9dc3556a`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47113276038 (green); integration merge `9df8e163` on `feat/cockpit-v1`.

Tracked the shipped `web/` shell-top-nav workspace, root `web:*` scripts, agent docs and the issue tracker; added `.github/workflows/ci.yml` (install both workspaces, unit tests, both typechecks, web build, Astryx doctor). The clean-checkout CI run is the proof; 216 tests passed and the doctor reported 0 warnings.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
