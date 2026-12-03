# 04: Serve the cockpit from the worker origin

**What to build:** The same worker that serves the API serves the built cockpit as a single-page app. `/health` and `/v1/*` keep their behaviour, and the responses carry the security headers the spec names.

**Blocked by:** 01 (Adopt the cockpit scaffold).

Status: resolved

- [ ] A locally started worker serves the built cockpit at `/`, and a deep link also returns the app shell.
- [ ] `/health` returns the health JSON. `/v1/*` routes behave as before. An unknown `/v1/*` path remains an API 404 rather than the app shell.
- [ ] Responses carry `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and a content security policy that allows no wildcard script or connection source and permits only what the built cockpit needs: same-origin scripts, its styles, and the same-origin WebSocket.
- [ ] The deployed worker uses the built `web/dist` output. `web/dist/` stays out of git.
- [ ] `npm run web:build`, `npm test` and `npm run typecheck` pass, and all GitHub checks are green on the pushed branch.
- [ ] Deploy only after the checks are green.

## Comments

### 2026-12-03 — same-origin evidence recorded

`scripts/edge-check.mts` now has a delimited, read-only
`same-origin delivery` section that runs against local workerd and production
alike. It asserts:

- `/` returns the HTML shell and a deep link (`/slots/deep-link-check`) returns
  the same shell;
- `/health` returns its JSON and an unknown `/v1/*` path stays a JSON 404;
- the shell, a built `/assets/*` file, `/health` and the JSON 404 all carry
  `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`,
  `X-Content-Type-Options: nosniff`, and a CSP with `default-src 'self'`,
  `frame-ancestors 'none'` and no wildcard in `script-src`/`connect-src`.

Local run against fresh workerd on port 8831 (50 checks passed):

```text
  ok  health
  ok  same-origin shell, deep link, asset, health and JSON 404 carry the security headers
  ...
50 checks passed
```

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/04-serve-cockpit-same-origin` @ `b0577747`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47114858799 (green); integration merge `8e562cdf` on `feat/cockpit-v1`.

Worker-first static assets over `web/dist` with SPA fallback; `/health` JSON, unknown `/v1/*` JSON 404, `/` and deep links return the shell; XFO/Referrer-Policy/nosniff/CSP on every response including 101 WebSockets and assets. The review fix added a read-only same-origin-delivery section to `scripts/edge-check.mts` so this is asserted, not just curl-proven.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
