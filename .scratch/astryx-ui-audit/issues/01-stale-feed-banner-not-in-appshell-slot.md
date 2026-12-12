# 01: The stale-feed notice sits inside three Destinations instead of AppShell's banner slot, so Config and the pre-first-snapshot state never show it

**What to build:** When the live feed is down, a Cockpit user sees one full-width notice above the rail on every Destination and while waiting for the first snapshot, instead of a notice inside three Destinations and none on Config.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: high
Screen: Cockpit shell
Source finding: Shell-F1; shell.md Rendered evidence D2; slots.md R16 and the open question in Slots-F2
Pass: first

## Acceptance criteria

- [ ] With the feed offline, the notice renders once, full width above the rail, on Slots, Exits, Commands and Config and during the pre-first-snapshot state; the Destinations are reached through `[data-testid="destination-slots"]`, `[data-testid="destination-exits"]`, `[data-testid="destination-commands"]` and `[data-testid="destination-config"]`. Proven by a browser render of the stale state at 1440x900 and 390x844; the scenario does not drive a stale feed today and no testid exists for the notice, so one would need adding.
- [ ] With the feed stale the rail still reports the feed through `[data-testid="feed-status"]` and `[data-testid="last-snapshot"]`, and no Destination renders its own copy of the notice. Proven by the same render.
- [ ] On Slots the header-slot hairline returns to y=167 at 1440 and y=365 at 390. Proven by measuring the same render; no testid exists for the hairline, so one would need adding.

## Problem

The Cockpit-wide "Live feed is down" notice is a `Banner` owned by the shell (`web/src/CockpitShell.tsx:104-125`) but threaded into three of the four Destinations as a `staleBanner` prop (`web/src/CockpitShell.tsx:282-289` Slots, `:300-307` Exits, `:312-319` Commands). Config takes no prop at all (`web/src/CockpitShell.tsx:322`), and the pre-first-snapshot branch renders no notice (`web/src/CockpitShell.tsx:268-278`), even though the feed can be stale there: `isStale` is true whenever `status` is `reconnecting` or `offline` (`web/src/CockpitShell.tsx:141`).

The render confirms both halves. In `app-stale-feed-offline-1440.png` the notice measures (320,72)–(1419,141): inside the page gutter, below the "Slots" h1, never above the rail and never full width; `app-stale-feed-offline-390.png` shows the same in-page placement at (20,120)–(369,210). In `app-waiting-first-snapshot-1440.png` the rail reads "Reconnecting…", so `isStale` is true, and **no notice renders anywhere**.

Placement also costs the Destinations pinned chrome. On Slots the notice pushes the header-slot hairline from y=167 to y=257 at 1440 (+90px) and from y=365 to y=475 at 390 (+110px), on top of chrome that already measures 167px of 900 and 365px of 844 (slots.md R14, R16).

## Reference

`component AppShell --props`, `banner`: "Banner slot for system-wide announcements, placed above the topNav". `component AppShell --detail full` anatomy, "Banner | No | The banner slot, for system-wide announcements. Renders above the top nav, inside the banner landmark." Confirmed in `web/node_modules/@astryxdesign/core/src/AppShell/AppShell.tsx:965-994`: the slot renders inside a `role="banner"` header region above the nav and content, and renders with a `sideNav` and no `topNav`. `template AppShellWithBanner` puts a `Banner container="section"` in exactly that slot. `component Banner --detail full`, "Use the card container inside page content and the section container for full-width messages that span the entire page", so `container="section"` (`web/src/CockpitShell.tsx:122`) is right for the slot and wrong for the in-page placement it has today.

Spec decision 18 settles the placement: the banner moves into AppShell's banner slot so every Destination shows it, including Config and the pre-first-snapshot state.

## Fix

In `SignedInCockpit` (`web/src/CockpitShell.tsx:151-324`), render the notice once in the shell slot:

```tsx
<AppShell
  contentPadding={0}
  banner={
    isStale ? (
      <StaleFeedBanner status={status} lastSnapshotAt={lastSnapshotAt} />
    ) : undefined
  }
  sideNav={…}>
```

Keep `container="section"`. Delete the `staleBanner` prop and every use of it: `web/src/CockpitShell.tsx:282-289`, `:300-307`, `:312-319`; `web/src/SlotsDestination.tsx:12,19,32`; `web/src/ExitsDestination.tsx:13,19,25`; `web/src/CommandsDestination.tsx:11,16,18`; `web/src/SlotTable.tsx:83,200,692`; `web/src/ExitTable.tsx:391,402,1008`; `web/src/CommandLog.tsx:23,32,54`.

Two consequences to handle in the same change:

- The pre-first-snapshot branch (`web/src/CockpitShell.tsx:268-278`) now renders the banner above it; the `lastSnapshotAt === null` description branch (`web/src/CockpitShell.tsx:116-120`) becomes reachable and must stay, see issue 07.
- Slots' pinned chrome shrinks by the banner's 90px at 1440 and 110px at 390. Slots' own `staleBanner` slot in `SlotTable.tsx:692` disappears with the prop; nothing else on that screen needs to change for this issue.

## Behaviour change

Yes. Before: the notice appears under the page heading on Slots, Exits and Commands only, inside the page gutter, and never on Config or while waiting for the first snapshot. After: it appears once, full width, above the rail, on every Destination and during the wait.

## Verify

Re-render the signed-in shell with a stale feed at 1440×900 and 390×844 and confirm the notice spans the full width above the rail on Slots, Exits, Commands and Config, and during the pre-first-snapshot state. Confirm the Destinations' header spacing still reads correctly once the prop is gone, and that Slots' header-slot hairline returns to y≈167 (1440) / y≈365 (390).

## Not verified

The template-side banner slot was **not captured** (`templates/AppShellWithBanner` was never rendered), so the placement is measured against `AppShell --props` and the framework source only. The stale notice on Exits, Commands and Config was never rendered, only Slots was captured with a stale feed. "Reconnecting…" with a snapshot on screen was not captured. No accessibility tree or screen-reader pass was run.
