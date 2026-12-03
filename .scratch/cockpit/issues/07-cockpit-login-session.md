# 07: Cockpit login and session lifecycle

**What to build:** The operator sees a login screen, logs in with the pool token, keeps the session across reloads, logs out, and returns to login with an explanation when the session expires or is revoked.

**Blocked by:** 01 (Adopt the cockpit scaffold), 03 (Browser session authentication), 04 (Serve the cockpit from the worker origin).

**Status:** ready-for-agent

- [ ] An unauthenticated visit shows the login screen inside the shipped top-nav shell. The template's demo content is removed.
- [ ] A correct token opens the cockpit. A wrong token shows an inline error, and the token is not echoed into the page.
- [ ] Reload keeps the session. Logout returns to login. An expired or revoked session returns to login with an explanation.
- [ ] The form is keyboard operable, every input is labelled, and the layout does not break at narrow widths.
- [ ] The Astryx doctor reports no warnings.
- [ ] All GitHub checks are green on the pushed branch.
