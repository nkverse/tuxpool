# 15: Login re-declares the page frame its shell already owns: nested `main` landmark and a doubled content gutter

**What to build:** A user on the signed-out screen gets one page frame: one `main` landmark and a single content gutter, so the card measures the template's width at phone width.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: high
Screen: Login
Source finding: Login-F2, login-R2
Pass: first

## Acceptance criteria

- [ ] At 390x844 the card measures x24-365 (342px, 24px gutters) and at 1440x900 it stays x520-919 (400px). Proven by a browser render of the signed-out screen; `[data-testid="login-token"]` must still resolve inside the card.
- [ ] The signed-out and session-checking states expose exactly one `main` landmark. Proven by reading the accessibility tree in that render.

## Problem

The signed-out screen draws its own page frame on top of the one `AppShell` already provides.

- `web/src/LoginScreen.tsx:69-74` renders `<Center role="main" axis="both" padding={6} width="100%" minHeight="100%">`.
- `web/src/CockpitShell.tsx:91-99` mounts it inside `<AppShell variant="surface" contentPadding={6}>` plus a
  `<VStack width="100%" height="100%" hAlign="center">` wrapper (`:92`).

Two consequences:

1. **Two `main` landmarks.** `AppShell` renders its children inside `role="main"`
   (`web/node_modules/@astryxdesign/core/src/AppShell/AppShell.tsx:1271`, `:1279` `<LayoutContent role="main">`),
   so `role="main"` at `LoginScreen.tsx:70` nests a second landmark. `component AppShell --detail full`, Don't:
   "Add your own skip link or `<main>` element. AppShell already renders both, and a second main landmark makes
   the first ambiguous."
2. **A doubled gutter.** `contentPadding={6}` (`CockpitShell.tsx:91`) plus `Center padding={6}`
   (`LoginScreen.tsx:72`) stack around the card.

Rendered (login-R2): in `app-login-signed-out-390.png` the card is x48–341 (294px) with 48px gutters and a 228px
input; in `login-card-390.png` it is x24–365 (342px) with 24px gutters and a 278px input. At 1440 the difference is
invisible because both cards hit the 400px cap (`app-login-signed-out-1440.png` and `login-card-1440.png`, both
x520–919).

Ownership: the duplicate `main` landmark belongs to Login (spec, "Cross-screen duplicates have one owner"). The
shell audit's copy (`findings/shell.md`, Shell-F2) is recorded as `wontfix` naming this issue as the owner.

## Reference

- `component AppShell --dense`: `children` is the "main content area, rendered inside `<main>`"; `contentPadding`
  is the "main content area padding".
- `template AppShellContentOnly` is the shipped shell for "full-bleed pages, auth screens, or embedded views" and
  passes no `role`, the app is already on the right shell, only the duplicate frame is wrong.
- `login-card` roots the screen in a single standalone `Center role="main" padding={6}`
  (`/tmp/opencode/astryx-templates/login-card/page.tsx:59-62,91`) because it has no host shell; the app has one.

## Fix

1. `web/src/LoginScreen.tsx:70`, drop `role="main"`.
2. `web/src/LoginScreen.tsx:72`, drop `padding={6}`.
3. `web/src/CockpitShell.tsx:92`, drop the redundant `<VStack width="100%" height="100%" hAlign="center">`
   wrapper and render `<LoginScreen …/>` and the "Checking session…" `Text` (`:93-95`) as direct `AppShell`
   children, or keep the `VStack` only for the `checking` branch.

`Center` keeps `axis="both"`, `width="100%"`, `minHeight="100%"`. `AppShell` keeps `contentPadding={6}`; the
`variant="surface"` on that line is a separate problem owned by issue 16 and must not be changed here.

## Behaviour change

Yes. Before: two `main` landmarks in the signed-out and session-checking states, and `contentPadding={6}` plus
`Center padding={6}` around the card (294px card with 48px gutters at 390). After: one `main` landmark and a single
padding layer, so the 390 card should measure the template's 342px with 24px gutters.

## Verify

- Render the signed-out screen at 390x844 and 1440x900 and measure the card: expect x24–365 (342px, 24px gutters)
  at 390 and an unchanged x520–919 (400px) at 1440, against `login-card-390.png` / `login-card-1440.png`.
- Confirm exactly one `main` landmark in the signed-out and `checking` states.
- Confirm the lockup → card gap and the card's inner 32px padding are unchanged
  (`app-login-signed-out-1440.png`: lockup baseline y342 → border y366, 24px).

## Not verified

- The `checking` branch (`CockpitShell.tsx:93-95`) is also the subject of Shell-F3 (loading surface); its shots
  `app-session-checking-1440.png` / `-390.png` belong to the shell pass.
- Vertical centring after the frame is removed: the app currently measures 296px above / 293px below at 1440
  (`app-login-signed-out-1440.png`). `login-card-1440.png` cannot be used as the reference for vertical position,
  its ground stops at y588 (login-R7, rendering artefact).
