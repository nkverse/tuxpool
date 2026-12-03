# 01: Adopt the cockpit scaffold and a green baseline

**What to build:** Track the cockpit workspace that already exists on disk, exactly as the template shipped it, and make the repository's checks run automatically. Do not change the template frame, theme or page content. A clean checkout must build the shell, and every later ticket must be able to prove itself against a real GitHub check.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] Git tracks the `web/` workspace (shell-top-nav scaffold, neutral theme in dark mode, StyleX compiler config, generated agent docs), the root `web:*` scripts and the agent docs. `web/dist/` and `node_modules/` stay ignored.
- [ ] A clean checkout installs both workspaces and runs the unit tests, the node typecheck, the web typecheck and the web build with no errors.
- [ ] The Astryx doctor reports no warnings.
- [ ] `npm run web:dev` shows the shipped top-nav shell unchanged.
- [ ] A GitHub Actions check workflow runs the install, test, typecheck, web build and Astryx doctor on every push and pull request, so "CI is green" is a real gate rather than an assumption.
- [ ] All GitHub checks are green on the pushed branch before hand-off.
