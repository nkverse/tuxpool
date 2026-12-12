# 11: The rail has no section divider and no headings, unlike the template's rail

**What to build:** The rail groups its Destinations with a divider and headings as the template's rail does, or the flat list is recorded as a deliberate convention.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: low
Screen: Cockpit shell
Source finding: shell.md Rendered evidence D6
Pass: first

## Acceptance criteria

- [ ] At 1440x900 the rail shows the chosen shape: a divider and heading rows with indented child items, or the flat list with the convention documented. Proven by a browser render of the shell; `[data-testid="destination-slots"]` must still resolve and stay selected.

## Problem

The scaffolded `shell-side-nav` groups its rail: `shell-side-nav-1440.png` shows a `<Divider />` under "Library" (y≈157), a "Personal" heading row with a collapse chevron at (265,174), and indented child items at x=40. The app's rail shows one flat list of four items and no divider, because it uses a single hidden-heading section (`web/src/CockpitShell.tsx:232`, `<SideNavSection title="Cockpit" isHeaderHidden>`).

Content-driven and defensible with four Destinations, but nothing in the spec or the code claims it as intentional, so the render records it as a deviation rather than a choice.

## Reference

`component SideNav --detail full` and `component SideNavSection` provide the grouping the template uses: a titled section, a `Divider` between groups, and child indentation. Rubric App fit, "the surface uses the app's established shell, page pattern, theme, density, wrappers and interaction conventions unless a deviation is intentional and evidenced"; the rubric's App conventions section says a documented app convention is not a finding, but this one is undocumented.

## Fix

Not `ready-for-agent` because the two options are a product call:

- **Keep the flat list and document it**, one comment on `web/src/CockpitShell.tsx:232` saying four Destinations do not warrant grouping, or a line in `web/AGENTS.md`. No visual change.
- **Adopt the template's grouping**, split into sections with headings and a `Divider`, which changes the rail's rhythm and the selected pill's position for every Destination.

Neither is specified by the audit. If grouping is adopted, the footer section (`web/src/CockpitShell.tsx:169`, `title="Account" isHeaderHidden`) is the same pattern and should be decided with it.

## Behaviour change

None if documented. Yes if grouping is adopted: the rail gains a divider and heading rows, and the item pitch and selected-pill position shift.

## Verify

If grouping is adopted, re-render `app-slots-1440.png`'s rail at 1440×900 and 390×844 and compare against `shell-side-nav-1440.png` / `-390.png` for divider position, heading row and child indentation.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

The template's own rail grouping is read from `shell-side-nav-1440.png`; the app's collapsed rail and the template's collapsed rail were not both captured, so grouping behaviour when collapsed is unmeasured. No interaction with `SideNav`'s resizable width (220–420px, `web/src/CockpitShell.tsx:161`) was rendered.

## Decision

Decided in the implementation pass (user delegated): No change will be made: accept the flat rail
list as it stands. The template grouping expresses a content hierarchy Cockpit does not have and its
section headers are hidden too, while Cockpit has one hidden-header section of four flat
destinations with no second group to divide from. Inventing headings would invent information
architecture.
