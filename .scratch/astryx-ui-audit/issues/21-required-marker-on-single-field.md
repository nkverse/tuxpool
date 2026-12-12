# 21: `isRequired` marks a single-field form as "Required"

**What to build:** A user on the single-field login form sees the field labelled "Pool token" with no "Required" marker, and the requirement is still communicated on an empty submit.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Login
Source finding: Login-F6, login-R4
Pass: first

## Acceptance criteria

- [ ] At 1440x900 and 390x844 the label row reads "Pool token" with no "Required" suffix, and `[data-testid="login-token"]` carries the decided `aria-required` state. Proven by a browser render of the signed-out screen.
- [ ] An empty submit still tells the user the token is required. Proven by a browser render of the empty-token submit.

## Problem

`web/src/LoginScreen.tsx:112` sets `isRequired` on the only field of the form, so the label row carries a visible
"Required" marker plus `aria-required` on a form where every field is required by definition.

Rendered (login-R4): `app-login-signed-out-1440.png` shows the label row at y467–478 reading "Pool token"
(x552–619) followed by a dimmer "Required" (x630–677); the input below has no placeholder.
`login-card-1440.png` has no label rows at all (`isLabelHidden`, `login-card/page.tsx:118,128`) and both of its
inputs carry placeholders.

The visible label is the stronger accessibility choice and must stay, the deviation is the extra "Required" marker
on a one-field form, and the absence of any placeholder hint.

## Reference

- `component TextInput --dense`, `isRequired` "Shows 'Required' indicator + sets aria-required".
- Neither shipped login template marks its fields required
  (`/tmp/opencode/astryx-templates/login-card/page.tsx:116-145`, `/tmp/opencode/astryx-templates/login/page.tsx`).
- `login-card` hides its labels because its heading already says what to type; the app's heading is "Log in" with
  the description "Enter the pool token to open the cockpit." (`LoginScreen.tsx:88-93`), so the visible label is
  what names the field and should not be hidden.
- `component Field --dense` redirects to `TextInput` when it already exposes label/description/status props, so no
  `Field` wrapper is involved.

## Fix

Pending the answer below. If the marker goes: drop `isRequired` at `web/src/LoginScreen.tsx:112` and let the
empty-submit message (issue 17) carry the requirement. Do not add a `Field` wrapper, do not hide the label, and do
not let `FormLayout`'s `defaultOptionality` re-introduce the marker (issue 18).

Optionally, if a hint is wanted, add a `placeholder` to the token input, but only if the answer says the label
alone is not enough.

## Behaviour change

Yes, if the marker is removed. Before: a visible "Required" marker and `aria-required` on the token field. After:
neither.

## Verify

- Render the signed-out screen at 1440x900 and 390x844 and confirm the label row shows "Pool token" with no
  "Required" suffix, and that the field's `aria-required` state matches the decision.
- Confirm the empty-submit path still communicates the requirement (issue 17's field-level message).

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question:** the marker is confirmed to render, it is visible in every Login shot at both widths, so
  the open question is not whether it renders but whether it should stay for screen-reader users or be removed to
  match the template. That is a product/accessibility call.
- Whether a `placeholder` hint is wanted at all; the template's placeholders exist because its labels are hidden,
  which is not this screen's situation.

## Decision

Decided in the implementation pass (user delegated): Drop isRequired from the token field only, keep
the visible label and add no placeholder, and do not let the FormLayout change reintroduce it. Empty
submit still carries the requirement through the field message Enter the pool token.
