# 03: The signed-out state renders two `main` landmarks

**What to build:** Nothing is built here: the duplicate `main` landmark in the signed-out state is fixed by the Login ticket that owns it, and this shell copy stays closed as `wontfix` naming that owner.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: high
Screen: Cockpit shell
Source finding: Shell-F2
Pass: first

## Acceptance criteria

- [ ] No change is made in the shell for this finding. Proven by the ticket's `Status: wontfix` and by the owner it names.
- [ ] After the Login owner's fix lands, the signed-out and session-checking states expose exactly one `main` landmark. Proven by reading the accessibility tree in a browser render of the signed-out state; no testid exists for the landmark, so the tree is read through the browser.

## Problem

The unauthenticated shell wraps `LoginScreen` in `AppShell` (`web/src/CockpitShell.tsx:91-99`), and `LoginScreen` declares its own landmark: `<Center role="main" …>` (`web/src/LoginScreen.tsx:69-74`). `AppShell` already renders its content as `<LayoutContent role="main" …>` (`web/node_modules/@astryxdesign/core/src/AppShell/AppShell.tsx:1279`), and `Center` spreads `...props` onto its root `div` (`Center.tsx:233-236`), so `role="main"` lands. The signed-out and session-checking states therefore expose two `main` landmarks, which makes the first ambiguous for assistive technology.

## Reference

`component AppShell --detail full`, Don't, "Add your own skip link or `<main>` element. AppShell already renders both, and a second main landmark makes the first ambiguous." `template AppShellContentOnly` is the sanctioned shell for auth screens and passes no `role`.

## Fix

None here. **Owner: Login** (`Login-F2`, issue range `15-21`). The fix belongs in `web/src/LoginScreen.tsx:70`, drop `role="main"` from `Center`, keeping the `AppShell` wrapper, and Login-F2 also covers the doubled content gutter (`padding={6}` on the same `Center`) and the redundant `<VStack width="100%" height="100%" hAlign="center">` wrapper at `web/src/CockpitShell.tsx:92`.

The shell's own copy of this finding is closed as `wontfix` per the cross-screen ownership rule in `.scratch/astryx-ui-audit/spec.md`: the duplicate `main` landmark belongs to Login, and the other screen writes its copy as `wontfix` naming the owner. Issue 05 covers the only signed-out-shell change this audit owns.

## Behaviour change

None from this issue. Login's fix changes assistive-technology behaviour: before, two `main` landmarks in the signed-out and session-checking states; after, one. No visual change.

## Verify

Not applicable, see Login's issue. If Login's fix lands, confirm in the accessibility tree that the signed-out and session-checking states expose exactly one `main` landmark.

## Not verified

No accessibility tree, screen-reader or axe pass was run; the claim is read from the Astryx doc and the framework source. The render pass captured the signed-out and session-checking states visually only.
