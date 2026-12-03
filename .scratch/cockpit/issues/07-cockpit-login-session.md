# 07: Cockpit login and session lifecycle

**What to build:** The operator sees a login screen, logs in with the pool token, keeps the session across reloads, logs out, and returns to login with an explanation when the session expires or is revoked.

**Blocked by:** 01 (Adopt the cockpit scaffold), 03 (Browser session authentication), 04 (Serve the cockpit from the worker origin).

Status: resolved

- [ ] An unauthenticated visit shows the login screen inside the shipped top-nav shell. The template's demo content is removed.
- [ ] A correct token opens the cockpit. A wrong token shows an inline error, and the token is not echoed into the page.
- [ ] Reload keeps the session. Logout returns to login. An expired or revoked session returns to login with an explanation.
- [ ] The form is keyboard operable, every input is labelled, and the layout does not break at narrow widths.
- [ ] The Astryx doctor reports no warnings.
- [ ] All GitHub checks are green on the pushed branch.

## Comments

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/07-cockpit-login-session` @ `1694b243`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47116623759 (green); integration merge `73eb4759` on `feat/cockpit-v1`.

Login screen inside the shipped top-nav shell; wrong token shows an inline error without echoing it; reload keeps the session; logout clears it; a revoked/expired session returns to login with an explanation; keyboard/labelled/narrow-safe. Browser evidence (agent-browser) covers each path and confirms no token in storage, URL or document.cookie.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
