# 07: `StaleFeedBanner`'s "no snapshot yet" branch is unreachable

**What to build:** Nothing is built here: the stale notice's "no snapshot yet" copy becomes reachable when the shell banner move lands, so the branch stays and this finding is closed.

**Blocked by:** 01

**Status:** wontfix

Severity: low
Screen: Cockpit shell
Source finding: Shell-F6
Pass: first

## Acceptance criteria

- [ ] After ticket 01 lands, the pre-first-snapshot state with a stale feed shows the notice reading "No snapshot has arrived yet. Reconnecting automatically." rather than a formatted timestamp. Proven by a browser render of that state; no testid exists for the notice, so one would need adding.
- [ ] No code is deleted for this finding and the ticket stays closed. Proven by the ticket's `Status: wontfix` and by the `lastSnapshotAt === null` branch still being present in `web/src/CockpitShell.tsx`.

## Problem

`StaleFeedBanner` branches on `lastSnapshotAt === null` and renders "No snapshot has arrived yet. Reconnecting automatically." (`web/src/CockpitShell.tsx:116-120`). Under the current composition that branch can never render: the banner is only passed to the three Destinations (`web/src/CockpitShell.tsx:282-289`, `:300-307`, `:312-319`), all of which sit behind the `snapshot === null` gate at `web/src/CockpitShell.tsx:268`, and `useLiveFeed` sets `snapshot` and `lastSnapshotAt` together in one `setState` (`web/src/use-live-feed.ts:28-30`) while `onStatus` (`:31-35`) spreads the current state, so `lastSnapshotAt` is null only while `snapshot` is null.

## Reference

Rubric Code health, "no dead code or wrapper hides a finding". `docs is-my-code-good` carries the same line.

## Fix

None. This finding is closed by spec decision 18: once the notice moves into AppShell's `banner` slot (issue 01), it renders above the pre-first-snapshot branch as well, so `lastSnapshotAt === null` is reachable and the branch must stay. The source audit's own fix text said as much ("there it does render while `snapshot === null`, so the branch becomes reachable and should stay").

Consequence for the agent implementing issue 01: do **not** delete the `lastSnapshotAt === null` description or the `lastSnapshotAt` prop while moving the banner. It becomes the copy the operator sees on a cold Cockpit.

## Behaviour change

None, the branch is unreachable today and becomes reachable only through issue 01's behaviour change, which that issue records.

## Verify

After issue 01 lands, render the pre-first-snapshot state with a stale feed and confirm the notice reads "No snapshot has arrived yet. Reconnecting automatically." rather than a formatted timestamp. `app-waiting-first-snapshot-1440.png` is the before-shot: the rail reads "Reconnecting… / No snapshot yet" and no notice renders at all.

## Not verified

`use-live-feed.ts:28-35` was read, not executed. No test covers the branch either way.
