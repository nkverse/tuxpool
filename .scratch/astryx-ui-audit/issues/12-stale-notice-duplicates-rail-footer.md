# 12: The stale notice and the rail footer state the same live-feed fact twice

**What to build:** With a stale feed an operator reads the last-snapshot time once, in one place, with no contradicting status wording between the rail and the notice.

**Blocked by:** 01, 05

**Status:** ready-for-agent

Severity: low
Screen: Cockpit shell
Source finding: shell.md Rendered evidence D7
Pass: first

## Acceptance criteria

- [ ] With the feed stale at 1440x900 and 390x844 the timestamp appears exactly once and the rail and the notice do not contradict each other. Proven by a browser render of the stale state; `[data-testid="last-snapshot"]` is the rail's copy and no testid exists for the notice, so one would need adding.

## Problem

With a stale feed the same fact is stated in two components in two different words. `app-stale-feed-offline-1440.png`: the rail footer reads "Offline / Last snapshot 06:19:00 PM" (from `FEED_LABEL` at `web/src/CockpitShell.tsx:209-211` and `lastSnapshotText` at `:142-145`, `:213-218`), while the notice in the page reads "Showing the last snapshot from 06:19:00 PM. Reconnecting automatically." (`web/src/CockpitShell.tsx:112-123`).

The two are not even redundant in the same way: the footer carries the status word and the time, the notice carries the time and the consequence. An operator reading either one alone gets half the picture, and the timestamp is rendered twice.

## Reference

`component Banner --detail full` and `component StatusDot --detail full`, the status dot's `label` is "Accessible label surfaced via aria-label" and its `tooltip` is "Tooltip text shown on hover to explain the status meaning"; the banner's `title`/`description` carry the message. Nothing in Astryx says which of the two should own the last-snapshot time. The render's D7 notes this is "what Shell-F1 + Shell-F4 would collapse into one status row".

## Fix

There is no standalone edit: the duplication disappears only when the notice moves into AppShell's banner slot (issue 01) **and** the rail footer's status row is rebuilt as one `SideNavItem` with `endContent` (issue 05). Both of those are open, and issue 05's unresolved question, where `lastSnapshotText` lives once the hand-built block is gone, is the same decision this issue needs.

A person must pick one owner for the last-snapshot time:

- **The banner**, the footer row keeps only the status word and dot; `lastSnapshotText` becomes the shell-slot banner's `description`. One place states the fact, and it is visible on every Destination.
- **The rail footer**, the banner keeps only "Live feed is down" and the reconnecting consequence; the rail keeps the timestamp. The fact stays visible while collapsed only if issue 05's collapsed form can show it.

## Behaviour change

Yes, whichever is chosen: the last-snapshot time appears in one place instead of two, and the copy of the other surface changes.

## Verify

Render a stale feed at 1440×900 and 390×844 after issues 01 and 05 land and confirm the timestamp appears exactly once, with no contradicting status wording between the rail and the banner.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

Only the offline variant was captured (`app-stale-feed-offline-1440.png`, `-390.png`); "Reconnecting…" with a snapshot on screen was not captured, so the duplication in that state is source-only. No screen-reader pass was run, so how the two surfaces are announced together is unknown.

## Decision

Decided in the implementation pass (user delegated): Let the rail footer own the timestamp, as
expanded text or only in the collapsed aria-label, and drop the time from the shell-slot stale
banner so its description reads Showing the last snapshot. Reconnecting automatically, with the no-
snapshot variant unchanged. The time is then stated exactly once in every state while the banner
keeps title and consequence.
