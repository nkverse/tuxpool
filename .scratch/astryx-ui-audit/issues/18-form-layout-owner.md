# 18: Field arrangement inside the login form is a raw `VStack` where `FormLayout` is the documented owner

**What to build:** The login form's fields are laid out by the documented form owner, with the spacing the screen shows today unchanged.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Login
Source finding: Login-F3
Pass: first

## Acceptance criteria

- [ ] At 1440x900 and 390x844 the input-to-button gap measures 16px and the label-to-input gap 8px, as today. Proven by a browser render of the signed-out screen.
- [ ] `[data-testid="login-token"]` and `[data-testid="login-submit"]` still resolve. Proven by `npm run e2e:browser`.

## Problem

`web/src/LoginScreen.tsx:104-126` wraps the form's children in `<VStack gap={4}>` (`:105`). `FormLayout` is the
documented owner of where fields go inside a form.

Rendered: no visible consequence. `app-login-signed-out-1440.png` measures input → button at 16px, the same as
`login-card-1440.png`, and the app's label → input gap (8px) matches the template's field → field gap (8px). This
is a structural improvement only, which is why it stays medium.

## Reference

- `component FormLayout --dense`: "A layout container that arranges form fields with consistent spacing and
  direction. FormLayout handles where fields go, not state or submission. Wrap it in a native `<form>` for that;
  `<form>` has no Astryx replacement, so it stays a plain element."
- 0.7.17 ships `Field`, `FieldLabel`, `FieldStatus` and `FormLayout` and **no** `Form` component
  (`component --list`, `search "form"`), so the native `<form>` at `:104` is correct and is not part of this
  problem.
- `component Field --dense` redirects: "Use TextInput … directly when they already expose label/description/status
  props", so `Field` must not be added here.
- Neither shipped login template uses `FormLayout`, which is why this is medium (a better owner exists) rather
  than high.

## Fix

Replace `<VStack gap={4}>` at `web/src/LoginScreen.tsx:105` with `<FormLayout>` (direction defaults to
`'vertical'`), imported from `@astryxdesign/core/FormLayout`, keeping the `TextInput` and the submit `Button` as
its children. The native `<form>` at `:104` stays.

Do not set `defaultOptionality` and do not touch `isRequired` at `:112`, the "Required" marker is issue 21 and is
still open. If `FormLayout`'s default spacing differs from the current `gap={4}`, keep the rendered 16px
input → button gap.

## Behaviour change

No, same vertical order and the same measured spacing.

## Verify

- Render the signed-out screen at 1440x900 and 390x844 and measure input → button: expect 16px, as in
  `app-login-signed-out-1440.png` and `login-card-1440.png`; label → input stays 8px.
- Confirm the `data-testid` values `login-token` and `login-submit` (`LoginScreen.tsx:115,123`) still resolve,
  the browser scenario depends on them.

## Not verified

- `FormLayout`'s default gap is not stated in `--dense`, so the 16px measurement above is the acceptance test.
- `astryx doctor --built` was not run for this pass (no build permitted), so setup correctness is taken from source
  plus the renders only.
