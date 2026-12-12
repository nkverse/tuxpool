# 06: The signed-out shell's `AppShell variant="surface"` paints a lighter ground under the darker login card, inverting the `login-card` relationship

**What to build:** A user on the signed-out screen sees the login card on the page ground, carried only by its 1px outline, as in the `login-card` template.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Cockpit shell
Source finding: Shell-F5; login.md Rendered evidence login-R1
Pass: first

## Acceptance criteria

- [ ] On the signed-out screen at 1440x900 and 390x844 the ground outside the card and the card interior both measure `#1b1b1b`, with only the 1px `#323232` outline between them. Proven by sampling a browser render of the signed-out screen; `[data-testid="login-token"]` identifies the field inside the card and no testid exists for the ground, so one would need adding.
- [ ] The session-checking state shows no root-background sliver around the centred text. Proven by the same render.

## Problem

The unauthenticated shell sets `variant="surface"` (`web/src/CockpitShell.tsx:91`) while the authenticated shell takes the default (`web/src/CockpitShell.tsx:152-153`). The source audit called this an unexplained deviation with no visible effect, on the reading that `AppShell.tsx:826-833` gives the content area `contentBgSurface` for both `surface` and `elevated` and `AppShell.tsx:1372-1381` sets only the shell root background, which `main` covers.

The render contradicts that for the signed-out state, where the login card is on screen. `app-login-signed-out-1440.png` and `app-login-signed-out-390.png`: the ground fills the whole viewport at `#262626` (corners and x=300,y=300 all `#262626`) while the card interior is `#1b1b1b`, so the card reads as a dark panel on a lighter grey field. `login-card-1440.png` and `login-card-390.png`: ground `#1b1b1b` and card interior `#1b1b1b`, so the template's card is only a 1px `#323232` outline on the page ground. The app's relationship is inverted against the template it is measured to.

The session-checking state shows no such sliver, `app-session-checking-1440.png` and `-390.png` are uniformly (38,38,38), because that state has no card. That is why the shell's own render pass recorded "no visible change"; the visible change needs the card.

## Reference

Spec decision 21 settles it, as amended after measurement: the signed-out shell switches `AppShell variant="surface"` to `variant="wash"` at `web/src/CockpitShell.tsx:91`. The visible ground is painted by AppShell's `LayoutContent` (`role="main"`), not by the shell root, so `surface` and the default `elevated` both leave `#262626`; `wash` paints root and content with `--color-background-body`, measured at `#1b1b1b` under a `#1b1b1b` card with a `#323232` outline, matching `login-card`. `section` and the bare default were measured and do not fix it.

`template AppShellContentOnly`, "Minimal shell with no navigation, useful for full-bleed pages, auth screens, or embedded views", and `AppShellSideNavOnly`, `AppShellWithBanner`, `AppShellShowcase` and the scaffolded `shell-side-nav` all take the default `variant`; no shipped AppShell usage sets it. The `login-card` template roots its screen in a standalone `Center` that paints `var(--color-background-body)` (`/tmp/opencode/astryx-templates/login-card/page.tsx:59-62,91`); the app has a host shell, so the shell's ground is the equivalent surface.

Severity note: the source audit graded this `low` on the assumption of no visible change. The render makes it a visible frame deviation from the template, which the rubric's `high` definition ("the frame differs from the template … in a way the user sees") arguably covers; it is graded `medium` here because the surface stays legible and nothing about the operator's task degrades. Re-grade if the user reads the yardstick more strictly.

## Fix

Set `variant="wash"` on the signed-out shell at `web/src/CockpitShell.tsx:91`:

```tsx
<AppShell variant="wash" contentPadding={6}>
```

`wash` is the only measured variant that reaches the body colour: it sets the root to `variantWash` (`AppShell.tsx:332-334`) and the content to `contentBgWash` (`AppShell.tsx:454-456`), both `--color-background-body`. With no topNav or sideNav in this branch the nav, divider and elevated-corner paths are inert. Measured in the scratch app: ground `(27,27,27)`, card `(27,27,27)`, border `(50,50,50)`, identical to `login-card`.

The `VStack width="100%" height="100%" hAlign="center"` wrapper at `web/src/CockpitShell.tsx:92` belongs to the duplicate-frame fix owned by Login (issue 03) and is not touched here.

## Behaviour change

Yes, visually. Before: the login card is a `#1b1b1b` panel on a `#262626` field. After: the ground under the card should be the body colour, matching `login-card`.

## Verify

Re-render the signed-out state at 1440×900 and 390×844 and sample the ground outside the card: it must be `#1b1b1b`, not `#262626`, with the card distinguishable only by its 1px `#323232` outline, as in `login-card-1440.png` / `login-card-390.png`. Also confirm the session-checking state is unchanged (no root-background sliver around the centred text).

## Not verified

Whether the fix reaches the body colour on the running app: the measurement was made in the scratch app with the installed 0.7.17 `AppShell`, not on the real signed-out screen, which is what the acceptance criteria require. Both themes carry identical colour tokens, so this is a ground choice, not a palette difference. No product build or type check was run.
