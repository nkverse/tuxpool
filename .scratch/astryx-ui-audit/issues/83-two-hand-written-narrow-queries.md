# 83: Two hand-written definitions of "narrow" while the theme already owns the breakpoint scale

**What to build:** Config and the table Destinations agree on what "narrow" means, so the nav/detail switch and the shell rail change together.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Config
Source finding: Config-F8
Pass: second

## Acceptance criteria

- [ ] At exactly 768px the shell rail and Config's nav/detail switch agree. Proven by a browser render at 768px, reaching Config through `[data-testid="destination-config"]`.
- [ ] At 1024px with a coarse pointer the chosen behaviour holds. Proven by a render at that width.

## Problem

Config decides it is narrow with its own query, `useMediaQuery("(max-width: 768px)")` (`web/src/ConfigEditor.tsx:91`),
while the two table Destinations share a different one,
`"(max-width: 768px), (max-width: 1024px) and (pointer: coarse) and (hover: none)"`
(`web/src/table-view.ts:7-8`), and the shell passes no `mobileNav` to `AppShell` at all
(`web/src/CockpitShell.tsx:152-154`), so `AppShell` keeps its own default.

The two hand-written queries also disagree at the boundary: `AppShell`'s `md` edge is exclusive (768px is desktop) while
`(max-width: 768px)` includes 768, so at exactly 768px the rail is docked and Config shows its nav/detail switch.

**The frame itself is not in question.** The template hand-rolls the same narrow nav/detail switch, the same
`useMediaQuery('(max-width: 768px)')`, a `mobileView` state and a `Toolbar` back button, so the structure matches the
yardstick and must not be restructured. Only the duplicated definition of "narrow" is at issue.

## Reference

- `component AppShell --props`, `mobileNav.breakpoint` "defaults to 'md', resolves through the nearest Theme's
  widthBreakpoints, and switches to the wider layout at equality".
- `docs author-a-theme`, `widthBreakpoints` defaults 640 / 768 / 1024 / 1280 / 1536; "Breakpoint configuration alone emits
  no CSS".
- The project's theme keeps those and adds `when {pointer: coarse, width: {below: "lg"}}`
  (`web/src/themes/tuxpool/tuxpool.js:529-556`), which is what `web/src/table-view.ts:8` approximates by hand.
- `docs layout/responsive` names `AppShell mobileNav` and `useMediaQuery` as the two mechanisms.
- **Evidence gap:** 0.7.17 exposes no breakpoint tokens and no `useBreakpoint` hook, `search "useBreakpoint
  widthBreakpoints hook"` and `docs tokens --full` return none, so app code cannot read the resolved number. Only
  `AppShell mobileNav.breakpoint` is available.

## Fix

Pending the answer below. Either:

- **(a) state the contract once**, add `mobileNav={{ breakpoint: "md" }}` to the `AppShell` at
  `web/src/CockpitShell.tsx:152` and export a single narrow query from `web/src/table-view.ts` that Config also reads; or
- **(b) keep two queries** and comment each against the theme's `md` and `below lg` names, including the off-by-one at
  768px.

Do not restructure the nav/detail switch: it is template-faithful.

## Behaviour change

None if the numbers are kept. If Config adopts `COMPACT_SURFACE_QUERY`, a 1024px coarse-pointer tablet gets the nav/detail
switch.

## Verify

- At exactly 768px, confirm the shell rail and Config's nav/detail switch agree.
- At 1024px with a coarse pointer, confirm whichever behaviour was chosen.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question:** which width Config should switch at, and whether one query should serve the shell, the tables and
  Config.
- The 390 detail view and its `Toolbar` back button were never rendered, both 390 shots are the nav view, so the switch
  and the back affordance are not inspected.
- No browser run at 768px or 1024px; the boundary claim is read from the `AppShell` and theme docs.

## Decision

Decided in the implementation pass (user delegated): Centralise the three narrow contracts in table-
view with names and comments and no numbers changed: the existing compact surface query, a named
Config narrow query at max-width 768px imported by Config, and an explicit mobileNav breakpoint md
on the shell AppShell. Document that at exactly 768px the shell is wide while Config is narrow as
two mechanisms deliberately not unified, with no nav or detail restructure.
