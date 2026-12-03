# 03: Browser session authentication

**What to build:** An operator logs in once with the pool token. The browser receives an HttpOnly session cookie and never holds the token. Logout, expiry, cookie authentication and origin rules behave as the spec requires.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] A wrong token returns 401, sets no cookie, and echoes no token.
- [ ] A correct token sets `tuxpool_session` with `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800`.
- [ ] Reading the session reports valid or invalid. Deleting it clears the cookie, and a later request without the cookie is unauthenticated.
- [ ] The cookie authenticates every existing authenticated HTTP route and can mint a UI socket ticket. It cannot mint a runner ticket.
- [ ] A cookie-authenticated mutation with a foreign `Origin` header is rejected. With no `Origin` header it is allowed. Bearer-authenticated requests are unaffected.
- [ ] Unit tests cover session value round-trip, tamper and expiry, cookie flags, and origin comparison including scheme, host and port.
- [ ] The end-to-end harness covers wrong token, cookie read, logout, and foreign-origin refusal.
- [ ] `npm test` and `npm run typecheck` pass, and all GitHub checks are green on the pushed branch.
