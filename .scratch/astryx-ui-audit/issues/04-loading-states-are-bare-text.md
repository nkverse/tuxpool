# 04: Both loading states are a bare `Text` with no loading affordance and no announcement

**What to build:** A user waiting on a session check or on the first snapshot sees one loading affordance in the same place in both states, announced once to a screen reader.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Cockpit shell
Source finding: Shell-F3; shell.md Rendered evidence D5; Slots-F14
Pass: first

## Acceptance criteria

- [ ] The session-checking and pre-first-snapshot states render the same loading affordance in the same position at 1440x900 and 390x844. Proven by a browser render of both states; no testid exists for either state, so one would need adding.
- [ ] The transition into the waiting state is announced once, not on every re-render. Proven by reading the live region in the browser; the app's announce region has no testid, so one would need adding.

## Problem

The shell has two loading states and both render a single line of supporting text with nothing else:

- Session check: `<Text type="supporting">Checking session…</Text>` (`web/src/CockpitShell.tsx:93-95`).
- Pre-first-snapshot: `<Text type="supporting">Waiting for the first snapshot…</Text>` inside `Layout` → `LayoutContent padding={6}` → `Section padding={0}` (`web/src/CockpitShell.tsx:268-278`).

Neither has a spinner, a heading, or a live-region announcement, and the two do not even agree with each other. `app-session-checking-1440.png`: "Checking session…" is (669,30)–(769,39), horizontally centred (centre x=719 of 1440) but pinned 30px from the top of a 900px viewport, no spinner, no heading; `app-session-checking-390.png` is the same at (144,30)–(244,39). The waiting state is top-left (`app-waiting-first-snapshot-1440.png`, see issue 02). The app already imports `useAnnounce` at `web/src/App.tsx:5` but never announces either transition.

Slots-F14 records the same defect from the Slots side (`web/src/CockpitShell.tsx:268-278`) and asks who owns it. The shell owns it: the branch is in `CockpitShell.tsx`, not in the Slots Destination.

## Reference

`component Spinner --detail full`, "An animated loading indicator for processes with unknown duration, such as data fetching"; "Provide a meaningful label to describe what is loading for screen reader users"; "Don't stack multiple spinners in the same view; use one to represent the overall loading state." `component Center --dense`, "Use for empty states, loading screens, login forms." `component AppShell --detail full`, "Start the page heading inside children… the first heading in the content area is the page h1" (neither state has one). `component EmptyState` is the wrong owner: it is for "empty lists, zero search results", not a pending fetch. `hook useAnnounce`, "Use it for state that is only conveyed visually… loading and saved confirmations (WCAG 4.1.3 Status Messages)". Rubric: "Choose the root that matches the surface: `Layout` for a page, `Center` for centred content."

## Fix

The candidate fix, if a spinner is the chosen affordance:

- `web/src/CockpitShell.tsx:93-95` → `<Center><Spinner label="Checking session…" aria-label="Checking session" /></Center>`.
- `web/src/CockpitShell.tsx:268-278` → `<Center><Spinner label="Waiting for the first snapshot…" aria-label="Waiting for the first snapshot" /></Center>`, dropping the `Layout`/`LayoutContent`/`Section` chain (which also closes issue 02).
- Announce the transition into the waiting state once from `useLiveFeed`'s caller with `useAnnounce("Waiting for the first snapshot")`. The app-wide `useAnnounce` duplication is owned by Config, so coordinate rather than adding a second announcer here.

This is **not** `ready-for-agent` because the affordance is a design call the audit cannot make: `Spinner` docs send content of known dimensions to `Skeleton` (the slot table's shape is known, but the shell cannot know the Destination's shape), and Slots-F14 proposes an `EmptyState` instead. A person must pick `Spinner`, a `Skeleton` region, or an `EmptyState` before this is implementable.

## Behaviour change

Yes, if implemented as above. Before: a line of supporting text with no loading affordance and no announcement, top-pinned in one state and top-left in the other. After: one centred spinner with a visible label, announced once.

## Verify

Render both states at 1440×900 and 390×844 and confirm the two agree on placement, that a loading affordance is visible, and that the announcement fires once per transition into the waiting state and not on every re-render.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

The template ships no loading state, so there is no template counterpart to compare against (D5 records this as an app defect, not a deviation). No accessibility tree, screen-reader or axe pass was run; the `useAnnounce` claim is read from the hook docs, not measured. `astryx doctor --built .`, `tsc --noEmit` and `npm test` were not run; `astryx doctor` (source mode) left `core-props` and `button-actions` unchecked.

## Decision

Decided in the implementation pass (user delegated): Render both waiting states as a centred
Spinner, with labels Checking session and Waiting for the first snapshot, and delete the Layout
chain in the pre-first-snapshot state. Announce each entry into a waiting state once, politely and
without the ellipsis, guarded by a ref so re-renders never re-announce. Use no Skeleton, because the
duration and destination dimensions are unknown, and no EmptyState, because it is the wrong owner
for a pending fetch.
