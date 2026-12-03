# 04: Serve the cockpit from the worker origin

**What to build:** The same worker that serves the API serves the built cockpit as a single-page app. `/health` and `/v1/*` keep their behaviour, and the responses carry the security headers the spec names.

**Blocked by:** 01 (Adopt the cockpit scaffold).

**Status:** ready-for-agent

- [ ] A locally started worker serves the built cockpit at `/`, and a deep link also returns the app shell.
- [ ] `/health` returns the health JSON. `/v1/*` routes behave as before. An unknown `/v1/*` path remains an API 404 rather than the app shell.
- [ ] Responses carry `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and a content security policy that allows no wildcard script or connection source and permits only what the built cockpit needs: same-origin scripts, its styles, and the same-origin WebSocket.
- [ ] The deployed worker uses the built `web/dist` output. `web/dist/` stays out of git.
- [ ] `npm run web:build`, `npm test` and `npm run typecheck` pass, and all GitHub checks are green on the pushed branch.
- [ ] Deploy only after the checks are green.
