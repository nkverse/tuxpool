# 81: Config announces outcomes a visible `Banner` already carries, and announces a remove-slot refusal from outside the open dialog (app-wide owner)

**What to build:** A screen-reader user hears each Config outcome once, and a remove-slot refusal is spoken from inside the open dialog.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Config
Source finding: Config-F5
Pass: second

## Acceptance criteria

- [ ] With `[data-testid="confirm-remove-slot"]` open, a refused remove is announced from inside the dialog. Proven by reading the live region in a browser run of the refused remove.
- [ ] No message is both announced and exposed with `role="alert"`. Proven by the same run.

## Problem

`announce` is called three times in `ConfigEditor`: the save rejection (`web/src/ConfigEditor.tsx:158`), the defaults
validation refusal (`:166`) and the add refusal (`:194`). Each announced string is also rendered, by `errorBanner`
(`web/src/ConfigEditor.tsx:283-287`, `:348`) and, for the remove flow, inside the `AlertDialog` `description`
(`web/src/ConfigEditor.tsx:486-488`).

The remove flow has a second problem that does not depend on the convention question. `announce` is called from `persist`
in the component body, not from inside the dialog, so while the remove `AlertDialog` is open the message goes to the
page-body live region, which a native modal hides from assistive technology, and the refusal may not be spoken at all.

**This issue owns the app-wide question** (`.scratch/astryx-ui-audit/spec.md`, cross-screen ownership rule). The other call
sites are `web/src/SlotControls.tsx:80`, `web/src/ExitTable.tsx:506` and `web/src/LoginScreen.tsx:40`; the other screens
write their copy as `wontfix` naming Config, and shell issue 04 already defers to this owner.

## Reference

- `hook useAnnounce` (0.7.17), Don't: "Announce content that is already visible and correctly labeled in the DOM; that
  doubles up for screen reader users." And: "A call made outside the modal, even by the component that renders it, uses the
  page-body region", while a call from inside an open Astryx modal "goes to a region inside that modal".
- `web/node_modules/@astryxdesign/core/src/Banner/Banner.doc.mjs:21`, "Banner status controls color and icon only; it does
  not create a live region. Announce async outcomes from the transition handler with useAnnounce. Pass role='alert' only for
  an urgent message… Do not also announce that message with useAnnounce."
- The two Astryx texts pull in opposite directions: Banner is non-live, so its text is not already announced, and the
  hook's "Don't" only bites if the Banner is given `role="alert"`. Login's issue 17 already treats its
  `announce(…, "assertive")` calls as the documented pattern.

## Fix

Pending the ruling below.

- **If the convention stands** (announce from the transition handler, Banner non-live, the Banner docblock): keep the three
  calls and fix only the modal case. Announce a remove refusal from inside the open dialog, a component rendered inside the
  `AlertDialog`, or `role="alert"` on the dialog's message, so it uses the modal's region, and never pair an announce with
  `role="alert"`.
- **If the ruling goes the other way**: drop `announce` at `web/src/ConfigEditor.tsx:158`, `:166` and `:194` wherever the
  banner or the dialog description already shows the text, and keep it only where nothing visible carries the outcome.

## Behaviour change

Screen-reader output only. Before: the same sentence is spoken and read, and during the remove dialog it may not be spoken
at all. After: it is spoken once, from inside the dialog where the modal exposes it.

## Verify

- With the remove dialog open, refuse a remove and confirm the message is spoken from inside the dialog.
- Confirm no message is both announced and exposed with `role="alert"`.
- If other screens change their copies, re-check `web/src/SlotControls.tsx:80`, `web/src/ExitTable.tsx:506` and
  `web/src/LoginScreen.tsx:40` against the same ruling.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question:** which Astryx text governs, the hook's "Don't announce visible content" or the Banner docblock's
  "announce async outcomes from the transition handler"? The findings file asks whether the app-wide habit is a documented
  convention rather than a defect.
- No screen-reader, accessibility-tree or axe pass was run; both claims are read from the hook and Banner docs.
- The remove dialog was never rendered (no shot), so the modal-region behaviour is unmeasured.

## Decision

Decided in the implementation pass (user delegated): Apply one rule app-wide: a Banner is not a live
region, so assertive outcomes are announced once from the transition handler and no Banner ever also
gets role alert, keeping that grep-clean. For remove refusal, persist gains an announce opt-out on
the remove path and handleRemove closes the dialog first while keeping request state so the panel
error banner shows the reason, then announces assertively, with the accepted-remove toast unchanged.
