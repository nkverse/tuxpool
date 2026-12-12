# 16: The ground behind the login card is lighter than the card, inverting the `login-card` relationship

**What to build:** Nothing is built here: the ground behind the login card is painted by the signed-out shell, which owns `web/src/CockpitShell.tsx:91`, so this Login copy stays closed as `wontfix` naming ticket 06.

**Blocked by:** 06

**Status:** wontfix

Severity: high
Screen: Login
Source finding: login-R1
Pass: first

## Acceptance criteria

- [ ] No change is made in `web/src/LoginScreen.tsx` for this finding. Proven by the ticket's `Status: wontfix` and by the owner it names.
- [ ] After the shell ticket lands, the ground outside the card and the card interior both measure `#1b1b1b` at 1440x900 and 390x844, with only the 1px `#323232` outline between them. Proven by sampling a browser render of the signed-out screen; `[data-testid="login-token"]` identifies the field inside the card and no testid exists for the ground, so one would need adding.

## Problem

`login-card` puts the card on the page ground, so the card reads as a 1px outline on the body colour. The app
paints a lighter ground behind a darker card.

- `app-login-signed-out-1440.png` and `app-login-signed-out-390.png`: the ground is `#262626` across the whole
  viewport (corners and x=300,y=300 all `#262626`) while the card interior is `#1b1b1b`, so the card reads as a
  dark panel on a lighter grey field.
- `login-card-1440.png` and `login-card-390.png`: ground `#1b1b1b` and card interior `#1b1b1b` (sampled at y120,
  y340, y500 inside the card and outside it), with the card carried only by its 1px `#323232` border, the same
  border the app draws.

Cause: `web/src/CockpitShell.tsx:91` mounts the signed-out screen in `<AppShell variant="surface" …>`, which
paints the surface token, where the template's standalone `Center` paints `var(--color-background-body)`
(`/tmp/opencode/astryx-templates/login-card/page.tsx:59-62`). Both themes carry identical colour tokens, so this
is a ground choice, not a palette difference (theme is out of scope per spec decision 9).

Ownership: the line that has to change lives in `web/src/CockpitShell.tsx:91`, which the shell issue owns. Spec
decision 21 settles the fix: "Signed-out shell drops `AppShell variant="surface"`". Implement it through the shell
issue, not by editing `CockpitShell.tsx` from this one.

## Reference

- Spec decision 21 (round 4): the render shows `variant="surface"` paints a lighter ground under a darker card,
  inverting the `login-card` relationship.
- `login-card` template source: `/tmp/opencode/astryx-templates/login-card/page.tsx:59-62` (ground),
  `:65-68` (400px cap), `:91` (root).
- The shell audit reached the same line from source (`findings/shell.md`, Shell-F5) and recorded that no shipped
  AppShell usage sets `variant`, so both shells should take the documented default.

## Fix

Drop `variant="surface"` from `web/src/CockpitShell.tsx:91`, leaving `<AppShell contentPadding={6}>` on the
signed-out shell. Nothing else in this screen changes; the ground is the shell's to paint.

## Behaviour change

Yes, and it is the point. Before: `#262626` ground under a `#1b1b1b` card. After: the card sits on the body ground
(`#1b1b1b`) and is carried by its 1px `#323232` outline, as in `login-card-1440.png` / `login-card-390.png`.

## Verify

- Render the signed-out screen at 1440x900 and 390x844; sample the ground outside the card and the card interior.
  Expect both `#1b1b1b`, with only the 1px `#323232` border separating them.
- Confirm no root-background sliver shows around the login column at either width.

## Not verified

- Evidence conflict to settle in the render: Shell-F5 read `AppShell.tsx:826-833` as giving the content area
  `contentBgSurface` for **both** `surface` and `elevated` (`elevated` goes transparent only when a `topNav` and a
  `sideNav` are both present, which this app never has), and concluded dropping the variant "changes nothing
  visible". The measured `#262626` ground says otherwise. If dropping `variant` leaves the ground at `#262626`,
  the ground is being painted elsewhere and the fix needs to be re-decided before this issue can be closed.
- The 401 / empty-token / session-notice states were rendered only on the current `#262626` ground
  (`app-login-error-empty-token-1440.png`, `app-login-error-wrong-token-1440.png`, `app-session-expired-1440.png`);
  banner contrast against the new ground was not computed for either ground (see issue 17, 20).

## Reason for wontfix

The shell owns the line that has to change, `web/src/CockpitShell.tsx:91`, and spec decision 21 settles the fix there: `variant="surface"` becomes `variant="wash"`, measured to match `login-card` (a `#1b1b1b` ground under a `#1b1b1b` card carried by its 1px `#323232` outline). `section` and the bare default were measured and do not fix it. This Login copy records the measurement and names ticket 06 as the owner, per the cross-screen ownership rule in `spec.md`.
