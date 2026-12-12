# 20: The session-ended notice is a `warning` and cannot be dismissed

**What to build:** A user whose session ended sees an informational notice they can dismiss, clearly distinct from the bad-token error.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Login
Source finding: Login-F5, login-R5
Pass: first

## Acceptance criteria

- [ ] In the expired-session state at 1440x900 and 390x844 the notice renders with the chosen status, and if it is dismissable a close control appears and dismissing removes it. Proven by a browser render of the expired-session state; no testid exists for the session notice, so one would need adding.
- [ ] The bad-token error and the session notice are distinguishable without relying on colour alone. Proven by the same render.

## Problem

`web/src/LoginScreen.tsx:96-98` renders `<Banner status="warning" title={notice} container="card" />` for
`notice`, which is `"Your session ended. Log in again."` (`web/src/App.tsx:11`, set at `:20-24`) and is cleared only
on successful sign-in (`web/src/App.tsx:95-98`).

An ended session is a state to inform about, not a hazard. The pool-unreachable and bad-token messages already use
`status="error"` (`LoginScreen.tsx:101`), so the three messages on one screen currently read as two different
severities.

Rendered (login-R5, confirming Login-F5): `app-session-expired-1440.png`, banner x552–887, y433–476, fill
`#4a401c`, warning triangle plus the notice, with no close control anywhere in the banner.
`app-session-expired-390.png`, the same banner wrapping to two lines (y395–458, 64px tall). It occupies the exact
box the error banner occupies in `app-login-error-empty-token-1440.png` / `app-login-error-wrong-token-1440.png`,
so an expired session and a bad token are told apart only by colour and icon.

## Reference

- `component Banner --dense`, `status: 'info' | 'warning' | 'error' | 'success'` "controls icon+color";
  `isDismissable` / `onDismiss` for dismissal; `container: 'card' | 'section'`.
- `container="card"` inside the card matches the `login` template's banner placement and stays as is.
- No template counterpart exists for a session notice, so only the app side is judged.

## Fix

Pending the answers below. If the notice becomes dismissable, `onDismiss` has to clear it in the owner: the
`notice` state lives in `web/src/App.tsx:16` (`setNotice(null)`, already used at `:96`), so a dismissal callback
must be threaded `App.tsx` → `CockpitShell.tsx:79-101` → `LoginScreen.tsx:22-26` and wired to `onDismiss`.

## Behaviour change

Yes, if the answers go that way. Before: a yellow warning banner that persists until sign-in. After (if both
answers are yes): a blue info banner the operator can dismiss.

## Verify

- Render the expired-session state at 1440x900 and 390x844 (`app-session-expired-1440.png` /
  `app-session-expired-390.png` are the current renders): confirm the chosen status colour and, if dismissable,
  that a close control appears and that dismissing removes the banner and clears `notice`.
- Confirm the banner no longer occupies the same visual slot as the error banner in a way that confuses the two,
  or accept the slot and rely on colour/icon.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question 1:** should the notice be dismissable, or must the explanation stay until sign-in? Product
  call.
- **Blocking question 2:** `status="info"` versus `status="warning"`, the audit's reading is that an ended
  session is informational, but the severity choice is a product call.
- Notice-banner contrast (`#4a401c` on `#1b1b1b`) was measured as fills but never computed, and the ground changes
  under issue 16.

## Decision

Decided in the implementation pass (user delegated): Make the session-ended banner status info and
dismissable, with onDismiss clearing the notice in its owner in App and threaded through to
LoginScreen. Leave container card unchanged and leave the bad-token error banner untouched so the
two differ by status, icon and wording.
