# 73: The status dot is colour-only, `delivered` renders near-white, and the status word sits in another group

**What to build:** Each command's status is carried by more than colour, and `delivered` no longer reads as blank.

**Blocked by:** 63

**Status:** ready-for-agent

Severity: low
Screen: Commands
Source finding: Commands-F8; commands.md Rendered evidence N4
Pass: second

## Acceptance criteria

- [ ] All four statuses (`queued`, `delivered`, `acked`, `failed`) render at 1440x900 and 390x844 with a distinct non-colour mark, and `[data-testid="command-status"]` still resolves on the row. Proven by browser renders of the four states and by `npm run e2e:browser`.

## Problem

Each entry's status is carried by a bare `StatusDot` inside the marker card
(`web/src/CommandTimeline.tsx:46-50`) with no `icon`, while the server's status word is a separate
`Text` in the meta row below the card (`web/src/CommandTimeline.tsx:178-183`). Four states map to
four colours (`web/src/command-log-model.ts:35-40`).

N4 measures what that produces in `app-commands-1440.png` and `app-commands-390.png`: `failed`
renders `#FFAEA7`, and `delivered`, mapped to `accent` at `web/src/command-log-model.ts:37`,
renders `#F1F1F1`, near-white, which reads as "no status" rather than as a state. The status word
sits about 90px to the right of and 50px below the dot, so dot and word are in different visual
groups.

This is not an accessibility blocker: the entry does show the server's own status word, so the four
states are distinguishable without colour. It is a legibility and grouping problem, and nothing
marks an in-flight command as live.

## Reference

- `astryx component StatusDot --dense`
  (`web/node_modules/@astryxdesign/core/dist/StatusDot/StatusDot.d.ts`), "By default the dot
  conveys status by colour only, which is not accessible in isolation (WCAG 2.1 SC 1.4.1)… pass
  `icon` so the status carries a non-colour mark"; `icon` is "painted in the dot's `currentColor`
  ink" and "use a different icon per status"; `isPulsing` exists for activity and respects
  `prefers-reduced-motion`.
- The variants 0.7.17 ships are `success | warning | error | accent | neutral`
  (`web/node_modules/@astryxdesign/core/dist/StatusDot/index.d.ts`), so a tone remap is app code, not
  a theme change. The theme is out of scope (spec decision 9) and no palette change is proposed here.
- `pages/incident-console/page.tsx:20` states the shipped intent: "StatusDot (severity) and Token
  (state), not decorative badges."

## Fix

Pending the two answers below. The mechanics:

1. Pass a distinct `icon` per status through `StatusDot`'s `icon` prop, rendered through an Astryx
   icon surface, `<StatusDot variant={row.statusTone} label={row.statusDescription} icon={<Icon icon={…} size="xsm" />} />`
   and set `isPulsing` for the in-flight states (`queued`, `delivered`).
2. If the operator wants `delivered` to stop reading as "no status", remap its tone in
   `web/src/command-log-model.ts:35-40` (for example to `neutral` or `success`), an app-side mapping
   change, not a palette change.
3. Grouping: issue 63's row puts the dot in `startContent` and the status word in `endContent`, so
   both are inside one row but at opposite ends. If dot and word must read as one group, move the
   status word beside the dot (in `startContent`) or into the label, in the same change as issue 63.

## Behaviour change

Yes, if the answers go that way: the marker gains a glyph per status, in-flight commands pulse
(respecting `prefers-reduced-motion`), and the dot and word may move into one group.

## Verify

- Render all four statuses (`queued`, `delivered`, `acked`, `failed`) at 1440×900 and 390×844 and
  confirm each carries a distinct non-colour mark, and that `delivered` no longer reads as blank.
- Confirm `data-testid="command-status"` still resolves on the row
  (`scripts/cockpit-scenario.mts:1576-1584` asserts the status word is in the row text).

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question 1:** which four glyphs? That is a design choice, and the theme is out of scope
  for this audit.
- **Blocking question 2:** should `delivered` keep the `accent` tone that renders near-white, or be
  remapped? No palette change is proposed either way.
- Only two of the four statuses were ever rendered, `acked` and `queued` never appeared on screen,
  and no acknowledged command row was captured (`commands.md`, "Not captured").

## Decision

Decided in the implementation pass (user delegated): After ticket 63 remap delivered tone from
accent to neutral by extending the tone union in command-log-model, and set isPulsing on the dot for
queued and delivered. Status is then carried non-colour by the visible server word plus the in-
flight pulse, with no glyphs inside the dot.
