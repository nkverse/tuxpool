# 05: The rail footer rebuilds the live-feed status row by hand, so it sits off the item icon axis in both rail states

**What to build:** A user sees the live-feed status row on the rail's item axis in both rail states, with the last-snapshot time shown in exactly one place.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Cockpit shell
Source finding: Shell-F4; shell.md Rendered evidence D3 and D4
Pass: first

## Acceptance criteria

- [ ] With the rail expanded and with the rail collapsed at 1440x900, the status row's dot sits on the nav item icon axis. Proven by a browser render of both rail states; `[data-testid="feed-status"]` and `[data-testid="last-snapshot"]` must still resolve in the expanded rail.
- [ ] With the rail collapsed at 390x844 in the drawer, the status row still renders. Proven by a render of the drawer, opened through `[data-testid="mobile-nav-toggle"]`; no testid exists for the drawer's status row, so one would need adding.

## Problem

The rail footer branches on `isRailCollapsed` (`web/src/CockpitShell.tsx:147`) and builds the status row by hand in both branches:

- Collapsed: `Tooltip` + `StatusDot` + two `VisuallyHidden` nodes + `SideNavItem` (`web/src/CockpitShell.tsx:170-196`). The same status string is written three times, tooltip content (`:176`), `StatusDot label` (`:181`) and `VisuallyHidden` (`:187`).
- Expanded: `Section` + `HStack` + `StatusDot` + two `Text` + `SideNavItem` (`web/src/CockpitShell.tsx:197-229`).

The render shows both branches off the item axis. `app-slots-1440.png`: the status dot is at x=23, the "Live" label at x=38, "Last snapshot 06:16:36 PM" at x=23, while the nav item icons are at x=17 and the "Log out" icon at x=19, the dot is 6px right of the icon column and reads as a different kind of row from the items around it; the same 23px offset appears in the drawer (`app-shell-drawer-390.png`, dot at x=94 with the drawer edge at x=71). `app-shell-rail-collapsed-1440.png`: the dot is (8,808)–(15,815), centre x=11.5, against nav icons (17,99)–(30,112) (centre 23.5), the "Log out" icon (19,829)–(31,842) and the chevron (21,873)–(26,882), 12px left of the column, and the only thing in the rail not on the icon axis. A static shot cannot show the `Tooltip` (`:172-186`), so what the dot means is invisible without hover.

A consequence of the hand-built block is also visible in the drawer: `app-shell-drawer-390.png` shows the status block reading as a fifth nav row under Config, because `SideNav` composes drawer mode as header → items → footer in flow (`SideNav.tsx:889-913`) and the footer is not bottom-pinned there (last ink at y=302 of an 844px drawer). The drawer itself, unpinned footer, content-surface panel, right-anchored with a 70px backdrop strip, is framework-owned (D8), but the shape of the app's status row is not.

## Reference

The scaffolded `shell-side-nav` expresses rail status as `SideNavItem endContent={<StatusDot variant={status} label={statusLabel} />}` (`templates/shell-side-nav/page.tsx:148-152`), which `SideNav` collapses natively. `component SideNavItem --props`, `endContent`: "Passive right-side content only (badges, counts)". `component StatusDot --detail full`, `label` is "Accessible label surfaced via aria-label"; `tooltip`: "Tooltip text shown on hover to explain the status meaning". `hook useAnnounce`, Don't, "Announce content that is already visible and correctly labeled in the DOM; that doubles up for screen reader users" (the two `VisuallyHidden` nodes at `:187-188` are exactly that doubling). `component SideNav --detail full`, "Keep item labels short; they name icon-only items unless a meaningful aria-label supplies more context."

## Fix

The candidate fix is one footer that does not branch on `isRailCollapsed`:

```tsx
<SideNavItem
  label={`Live feed ${FEED_LABEL[status]}`}
  endContent={
    <StatusDot
      variant={FEED_DOT[status]}
      label={`Live feed ${FEED_LABEL[status]}`}
      isPulsing={status === "connecting" || status === "reconnecting"}
    />
  }
/>
```

followed by the existing "Log out" item, deleting the `Tooltip`, both `VisuallyHidden` nodes and the `Section`/`HStack`/`Text` block (`web/src/CockpitShell.tsx:170-229`).

Two things are unresolved, which is why this is `needs-info` rather than `ready-for-agent`:

1. **`lastSnapshotText` has no home.** The expanded branch's `Text type="supporting"` (`web/src/CockpitShell.tsx:213-218`, `data-testid="last-snapshot"`) is the only place the last-snapshot time is shown in the rail. Candidates: the `description` of the shell-slot banner from issue 01, or an expanded-only `Text type="supporting"` inside the `SideNavSection`. Issue 12 (the notice duplicating the footer) is resolved by the same choice.
2. **The drawer disagreement was not reproduced.** The source audit predicted "the drawer shows expanded items beside a collapsed footer". `app-shell-drawer-390.png` was taken with the rail expanded, so both branches rendered expanded and the prediction is untested, not disproved.

## Behaviour change

Yes, if implemented. Before: the collapsed rail shows a bare dot with a hover tooltip and a hidden duplicate announcement; the expanded rail shows a hand-built block 6px off the icon column. After: one status row that `SideNav` collapses itself, on the item axis in both states.

## Verify

A person must capture, before this can be closed:

- the **collapsed** rail at 1440×900 with the status row in place, to confirm the dot lands on the icon axis (centre x≈23.5), `app-shell-rail-collapsed-1440.png` is the before-shot;
- the **drawer at 390×844 with `isRailCollapsed` true** (collapse the rail on desktop first, then narrow, or collapse inside the drawer), which is the state no shot covers;
- the **template's own collapsed rail**, which was never rendered (`templates/shell-side-nav` collapsed: not captured), so the collapsed comparison is currently app-only;
- the hover tooltip, which a static screenshot cannot show.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

The template's collapsed rail and open drawer were not rendered, so D3 and D4 are measured against the template's expanded rail and the component docs only. The rail's resize handle was not captured. No screen-reader pass was run.

## Decision

Decided in the implementation pass (user delegated): Delete the collapsed-rail branch, Tooltip,
VisuallyHidden nodes and hand-built status block, and use one footer SideNavItem with the feed
label, an aria-label carrying the last-snapshot time, testid feed-status and a StatusDot endContent
that pulses while connecting or reconnecting. Only when the rail is expanded, keep the supporting
last-snapshot Text below it. Leave the Log out item unchanged.
