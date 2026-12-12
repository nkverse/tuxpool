# 17: The token field's validation message is owned by a card banner and never clears while the user types

**What to build:** A user who submits an empty token sees the message attached to the token field, and it clears as soon as the field has content; a rejected token still shows the card banner.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: high
Screen: Login
Source finding: Login-F1, login-R3, login-R6
Pass: first

## Acceptance criteria

- [ ] Submitting with `[data-testid="login-token"]` empty shows the message attached to that field with an error border, and no card banner appears. Proven by a browser render of the empty-token submit.
- [ ] Typing into `[data-testid="login-token"]` clears the field error immediately. Proven by the same render.
- [ ] A wrong token still renders the 401 message as the card banner. Proven by a browser render of the wrong-token submit; no testid exists for the banner, so one would need adding.

## Problem

The empty-token check is a *field* message, but it is rendered by a `Banner` in the card, and the error state is
stale.

- `web/src/LoginScreen.tsx:38-42`, the empty-token branch sets `error` and announces it.
- `web/src/LoginScreen.tsx:100-102`, `<Banner status="error" title={error} container="card" />` renders whatever
  `error` holds.
- `web/src/LoginScreen.tsx:106-116`, the `TextInput` has no `status`, so the field never shows an error state.
- `web/src/LoginScreen.tsx:45`, the only place `error` is cleared is the start of the next submit.
- `web/src/LoginScreen.tsx:110`, `onChange={setToken}` does not clear anything.

Rendered (login-R3, wording corrected): in `app-login-error-empty-token-1440.png` and
`app-login-error-wrong-token-1440.png` a full-content-width banner (x552–887, y433–476, 44px tall, fill `#513836`,
icon plus one line) sits **inside the card** between the description and the `Pool token` label, at the same width
as the field, it is not page-level. The input below keeps its neutral `#525252` border and `#262626` fill, with no
red border, no message under the field and an unchanged label.

Rendered (login-R6, side effect): the two error shots differ in 914 pixels, all inside the banner text
(x598–728, y449–461); field, label, button and card are pixel-identical and the field is empty in both, because
`web/src/LoginScreen.tsx:47-50` deliberately clears the token as the request starts ("The message below never
includes what was submitted"). That secret-handling decision is app-intentional and stays; the visible side effect
is that the operator sees an empty field under a banner that persists until the next submit.

## Reference

- `login-card` puts the credential error on the input: `<TextInput … status={loginFailed ? {type:'error',
  message:'Incorrect password. Try again.'} : undefined} />` and clears `loginFailed` in `onChange`
  (`/tmp/opencode/astryx-templates/login-card/page.tsx:132-144`).
- `component TextInput --dense` documents `status: {type:'error'|'warning'|'success', message?}` and
  `statusVariant`.
- `Banner` source docblock: "Banner carries no live-region role by default: an async outcome is announced from its
  transition handler through `useAnnounce`", so the `announce(…, "assertive")` calls at `LoginScreen.tsx:40,56,62`
  are the documented pattern and are not part of this problem.
- The `login` template also renders its request error as `<Banner status="error" title={error} container="card" />`
  inside the card (`/tmp/opencode/astryx-templates/login/page.tsx`), so keeping a card banner for the *request*
  outcome is template-consistent.

## Fix

1. Add an `isTokenMissing` boolean; set it in the empty-token branch at `web/src/LoginScreen.tsx:38-42` instead of
   `setError("Enter the pool token.")`, and keep the `announce("Enter the pool token.", "assertive")` call.
2. Clear `isTokenMissing` in `onChange` at `:110` (and in the submit path at `:45`).
3. Give the control the message: `<TextInput … status={isTokenMissing ? {type:'error', message:'Enter the pool
   token.'} : undefined} />` at `:106-116`.
4. Keep the `Banner` at `:100-102` for the request outcome only, `result.message` (`:55`) and `UNREACHABLE` (`:61`).
   Clear it with `setError(null)` when a new submit starts (`:45`) or when the input changes after a failed
   attempt, matching `login-card`.

## Behaviour change

Yes. Before: the empty-token message renders as a red banner inside the card, above the form, and stays on screen
while the user types a token; the field never shows an error state. After: it renders attached to the token field
and disappears as soon as the field has content. The request-failure banner is unchanged.

## Verify

- Submit with an empty token at 1440x900: the message appears under/attached to the field with an error border,
  and no card banner appears.
- Type into the field: the field error clears immediately.
- Submit a wrong token (`app-login-error-wrong-token-1440.png` is the current render): the 401 message still
  renders as the card banner.
- Compare against `login-card-1440.png` for the card's proportions; the template's own error state was **not
  captured** (its shots are the default render only), so the comparison rests on the template source plus the app
  renders.

## Not verified

- The template-side field error (`login-card/page.tsx:137-144`) was never rendered, so login-R3 is verified on the
  app side only.
- The two error states at 390x844 were not captured (narrow-width login error variants are 1440-only in the
  manifest); the field-level message must be checked at 390 for wrapping.
- The submitting state (`isLoading`, `LoginScreen.tsx:122`) was not captured in any shot.
- Error-banner contrast on the card ground (`#513836` on `#1b1b1b`) was measured as fills but never computed, and
  the ground itself changes under issue 16.
- Whether the 401 message should also move onto the field, as `login-card` does, rather than staying in the card
  banner: the fix above keeps it in the banner, which matches the `login` template. Flagging it, not blocking on it.
