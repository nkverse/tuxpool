# 08: `index.html` omits the phone full-screen opt-in AppShell documents

**What to build:** On a phone, the authenticated shell's top bar extends under the status bar and out to the screen sides, with its items kept inside the safe area.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Cockpit shell
Source finding: Shell-F7
Pass: first

## Acceptance criteria

- [ ] On a notched viewport or a real phone the authenticated shell's top bar draws under the status bar, with the logo and the hamburger inside the safe area. Proven by a device or notched-viewport render at 390x844; `[data-testid="mobile-nav-toggle"]` must still resolve.
- [ ] The signed-out and session-checking shells at the same width show no content under the status bar. Proven by the same render.

## Problem

`web/index.html:5` declares `<meta name="viewport" content="width=device-width, initial-scale=1.0" />`, without `viewport-fit=cover`. AppShell documents the opt-in as a Do, and the render shows the authenticated shell does draw a phone top bar that the opt-in would change: `app-slots-390.png` and `shell-side-nav-390.png` both show it at y 0–48, logo (8,8)–(39,39), hamburger (360,18)–(371,29).

The render also shows why the fix is not yet fully specified. The signed-out and session-checking shells have **no** phone top bar at 390 (`app-session-checking-390.png`, and D5 in `findings/shell.md`), and AppShell's doc says "A shell with no header region or phone top bar keeps no top inset; keep top padding there." Opting in therefore affects a shell that currently has no header to extend, and that shell's frame is being restructured by Login (issue 03 / `Login-F2`).

## Reference

`component AppShell --detail full`, Do, "On phones, opt the page into the full screen with `viewport-fit=cover` in the viewport meta tag (`width=device-width, initial-scale=1, viewport-fit=cover`). AppShell then extends its header under the status bar and out to the screen sides, and keeps the header's items and the end of the content inside the device's safe area… A shell with no header region or phone top bar keeps no top inset; keep top padding there."

## Fix

The change itself is one line in `web/index.html:5`:

```html
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
```

Before it can be marked ready, a person must answer: does the signed-out / session-checking shell need top padding once the page opts in, given it has no header region and no phone top bar? If yes, that padding belongs to the signed-out frame that Login is restructuring, so this issue and issue 03 must land together.

## Behaviour change

Yes, on phones. The authenticated shell's top bar extends under the status bar and out to the screen sides, with its items kept inside the safe area. On the signed-out shell the effect is not yet known.

## Verify

A person must capture, on a notched viewport or a real phone: the authenticated shell at phone width with the meta tag applied (top bar under the status bar, hamburger and logo inside the safe area), and the signed-out and session-checking shells at the same width (no top bar, check for content under the status bar).

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

Every render in this audit is an emulated 390×844 viewport with no notch or safe-area insets, so no capture can show the behaviour the opt-in changes. The phone top bar's existence is measured; its safe-area behaviour is not. No device pass was run.

## Decision

Decided in the implementation pass (user delegated): Change the viewport meta to include viewport-
fit=cover in one line after ticket 04 lands, with no other padding changes. The header-less shells
are centred full-height surfaces so nothing sits at the notch edge, and the authenticated shell
AppShell phone top bar owns safe-area insets once opted in. Verify on a notched viewport or device.
