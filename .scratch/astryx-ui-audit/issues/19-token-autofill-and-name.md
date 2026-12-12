# 19: The token field blocks credential autofill and carries no `name`

**What to build:** A returning user can have the pool token filled and saved by their browser or password manager.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Login
Source finding: Login-F4
Pass: first

## Acceptance criteria

- [ ] The rendered token input carries `name="pool-token"` and the recorded `autocomplete` value. Proven by inspecting `[data-testid="login-token"]` in a browser render.
- [ ] After typing a token and reloading, the browser offers or saves the credential as the decision records. Proven by a manual browser pass; no testid covers browser autofill.

## Problem

`web/src/LoginScreen.tsx:106-116` sets `type="password"` (`:108`) and `autoComplete="off"` (`:114`), and passes no
`htmlName`, so the input renders with no `name` attribute and nothing for a browser or password manager to key the
credential on.

## Reference

- `component TextInput --dense` documents `htmlName` ("HTML name attr for form submissions") and `autoComplete`
  ("Native autocomplete attr, forwarded unchanged").
- The shipped source writes only `name={isDisabled ? undefined : htmlName}`
  (`web/node_modules/@astryxdesign/core/src/TextInput/TextInput.tsx:530`), so without `htmlName` there is no
  `name`.
- Evidence gap: 0.7.17 ships no document on autofill for credential fields (`search "autocomplete password
  autofill"` returns only unrelated components/docs). The fallback is WCAG 2.1 SC 1.3.5 Identify Input Purpose,
  which expects `autocomplete="current-password"` on a password credential field.
- Neither shipped login template sets `htmlName` or `autoComplete`, so this is an app-level omission rather than a
  template deviation.

## Fix

Pending the answers below. If browser storage of the pool token is acceptable: add `htmlName="pool-token"` at
`:106-116` and change `autoComplete="off"` to `autoComplete="current-password"`. If it is a deliberate
product/security decision to keep the token out of browser storage: keep `autoComplete="off"`, add `htmlName`
only if a `name` is wanted for the native form submission, and record the decision in the issue's comments.

## Behaviour change

Yes, if the autofill path is taken. Before: no `name` and `autocomplete="off"`, so browsers and password managers
cannot offer or save the token. After: the field is identifiable and autofill is offered.

## Verify

- Inspect the rendered input in the browser: `name="pool-token"` and `autocomplete="current-password"` (or the
  recorded deliberate `off`).
- Type a token, reload, and confirm the browser's save/offer behaviour matches the decision.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question 1:** may the browser store the pool token? This is a product/security decision, not a UI one,
  and the audit cannot settle it from source.
- **Blocking question 2:** is `autoComplete="off"` deliberate today, or inherited from scaffolding?
- Not visible in any render, a `name` attribute cannot be seen in a screenshot, so this stays source-only.
- No autofill guidance exists in the installed 0.7.17 docs; the WCAG 1.3.5 fallback is the only external evidence.

## Decision

Decided in the implementation pass (user delegated): On the token TextInput set htmlName to pool-
token and autoComplete to current-password, replacing off. Browser and password-manager storage of
the pool token is accepted.
