# 03: Browser session authentication

**What to build:** An operator logs in once with the pool token. The browser receives an HttpOnly session cookie and never holds the token. Logout, expiry, cookie authentication and origin rules behave as the spec requires.

**Blocked by:** None (can start immediately).

Status: resolved

- [ ] A wrong token returns 401, sets no cookie, and echoes no token.
- [ ] A correct token sets `tuxpool_session` with `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800`.
- [ ] Reading the session reports valid or invalid. Deleting it clears the cookie, and a later request without the cookie is unauthenticated.
- [ ] The cookie authenticates every existing authenticated HTTP route and can mint a UI socket ticket. It cannot mint a runner ticket.
- [ ] A cookie-authenticated mutation with a foreign `Origin` header is rejected. With no `Origin` header it is allowed. Bearer-authenticated requests are unaffected.
- [ ] Unit tests cover session value round-trip, tamper and expiry, cookie flags, and origin comparison including scheme, host and port.
- [ ] The end-to-end harness covers wrong token, cookie read, logout, and foreign-origin refusal.
- [ ] `npm test` and `npm run typecheck` pass, and all GitHub checks are green on the pushed branch.

## Comments

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/03-browser-session-auth` @ `b1fbcaad`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47114280095 (green); integration merge `1d959906` on `feat/cockpit-v1`.

`POST/GET/DELETE /v1/session` with `tuxpool_session` (`HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800`), signed with `POOL_TOKEN`; cookie authenticates every HTTP route and mints only a UI ticket; foreign-Origin cookie mutations refused; Bearer unaffected. 12 unit tests (round-trip, tamper, expiry, flags, origin scheme/host/port) and 23 harness checks.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
