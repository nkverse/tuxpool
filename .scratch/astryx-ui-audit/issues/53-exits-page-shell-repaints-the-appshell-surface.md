# 53: The page `Layout` repaints a surface `AppShell` already owns

**What to build:** The Exits page no longer repaints a surface the shell already owns, and the screen looks the same.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Exits
Source finding: Exits-F7; exits.md Rendered evidence R6
Pass: second

## Acceptance criteria

- [ ] At 1440x900 and 390x844 the page surface still measures (38,38,38) and `[data-testid="exit-inspector"]` still docks at x=1060-1440. Proven by a browser render of Exits.
- [ ] `npm run lint` passes. Proven by `npm run lint`.

## Problem

`pageShell` sets `backgroundColor` to `--color-background-surface`
(`web/src/ExitTable.tsx:179-183`, the colour at `:182`), applied to the page `Layout` at `:996`.

`AppShell` paints its content area itself: `contentBgSurface` is `colorVars['--color-background-surface']`
(`web/node_modules/@astryxdesign/core/src/AppShell/AppShell.tsx:451-453`) and is applied whenever the
variant is `surface` or `elevated` (`:826-832`). The signed-in cockpit uses the default
`variant="elevated"` with a `sideNav` and no `topNav` (`web/src/CockpitShell.tsx:152-154`), and the
unauthenticated shell asks for the same colour by name (`AppShell variant="surface"`,
`web/src/CockpitShell.tsx:91`). So the screen paints the token its host has already painted.

No sibling Destination does this: `web/src/SlotTable.tsx:678-681` has no `xstyle`, and neither
`CommandLog.tsx` nor `ConfigEditor.tsx` contains a `stylex.create`, this file holds the app's only one.

## Reference

The rule is copied from `table-filter/page.tsx:1297-1311`, whose comment explains why it is load-bearing
**there**: "Layout is transparent by design, so without this the shell inherits whatever the host paints …
Owning the surface makes the page legible wherever it is embedded". That template is a standalone page with
no `AppShell` host; Exits has one.

**The rendered shots cannot settle this.** R6: every app shot's page surface measures (38,38,38) and every
template shot's measures (18,18,18) with identical token maps, because the template render app has no
`AppShell` and the page falls back to the base background. That difference is a host artefact, not an Exits
deviation, so this issue is judged from source.

`height: "100%"` and `minHeight: 0` in the same rule (`:180-181`) are **not** template copies
(`table-filter` uses `height: '100dvh'`) and have no `Layout` prop equivalent, so they are out of scope
here; `detailPanel.minWidth: 0` (`:193-195`) likewise has no prop equivalent.

## Fix

Delete `backgroundColor` from `pageShell` (`web/src/ExitTable.tsx:182`) and let the shell's surface show
through, as the three sibling Destinations do. Leave `height`, `minHeight` and `detailPanel` alone.

## Behaviour change

No, the colour underneath is the same token in both the signed-in (`elevated`) and signed-out
(`surface`) shells.

## Verify

- Re-render `app-exits-1440.png` and `app-exits-390.png` and confirm the page surface still measures
  (38,38,38), i.e. unchanged.
- Confirm the table still fills the viewport height and the Inspector still docks at the same geometry
  (x=1060-1440 at 1440).

## Not verified

The delete was not rendered, and no existing shot can prove it: the app shots' surface colour is
indistinguishable from the host's (R6), so only a re-render after the change answers it. Whether
`height: "100%"` / `minHeight: 0` are still needed was not verified, Slots renders without them, but Exits
was never rendered without them. The Exits stale-feed banner state and the scrolled state were never
captured.
