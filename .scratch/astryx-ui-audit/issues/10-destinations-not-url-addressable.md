# 10: Destinations are not URL-addressable

**What to build:** An operator can deep-link to a Destination, reload without losing it, and move between Destinations with Back and Forward.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Cockpit shell
Source finding: Shell-F9
Pass: first

## Acceptance criteria

- [ ] Each Destination is reachable by URL and survives a reload, and Back and Forward move between them. Proven by a browser run that navigates by URL; `[data-testid="destination-slots"]`, `[data-testid="destination-exits"]`, `[data-testid="destination-commands"]` and `[data-testid="destination-config"]` must still resolve.

## Problem

The four Destinations are in-memory state: `useState<View>("slots")` (`web/src/CockpitShell.tsx:146`) drives them, every `SideNavItem` uses `onClick` and none uses `href` (`web/src/CockpitShell.tsx:233-264`), and the source comment states the intent, "In-memory views; there is deliberately no router and no history" (`web/src/CockpitShell.tsx:42-43`). `isSelected` is set on each item (`:236`, `:244`, `:253`, `:261`), so `aria-current="page"` works, but a reload returns to Slots and Back/Forward do nothing.

## Reference

`component SideNavItem --props` provides `href`, and the scaffolded `shell-side-nav` gives every item one (`templates/shell-side-nav/page.tsx:150`, `:203-204`, `:208-210`). `component SideNav --detail full`, `isSelected` "sets aria-current='page'".

## Fix

None in this audit. This is a product decision about whether the operator needs deep links and browser history, not a UI defect, and it is **outside this audit's fix scope**: spec decisions 3 and 12 scope the first fix pass to the Cockpit shell, Slots and Login, and a router changes how every Destination is entered, which is beyond "restructuring screens to match template frames".

If the product wants it: give each `SideNavItem` an `href` and read the Destination from the URL. If it does not: keep the in-memory views and record the convention in `web/AGENTS.md`, so it reads as a documented decision rather than a local comment. The source comment shows intent, not a decision record.

## Behaviour change

Yes, if `href` is adopted, the URL changes and Back/Forward work. No change if the convention is documented instead.

## Verify

Not applicable until the product answers the question. If `href` is adopted, verify deep-linking to each Destination, reload preservation, and Back/Forward.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

No render covers a reload or history navigation; `e2e:browser` drives the Destinations by clicking the rail items. No routing library is present in `web/package.json` to check against.

## Decision

Decided in the implementation pass (user delegated): Hash-address the destinations as slots, exits,
commands and config without a router library, reading the initial hash and syncing view state on
hashchange for reload, deep links and Back or Forward. Each SideNavItem keeps onClick for test
drivers and gains the matching href, both calling one goToView helper that sets state and hash.
Replace the no-router comment with wording that destinations are hash-addressed, leaving aria-
current unchanged.
