# 02: The waiting-for-first-snapshot text has no padding at all, because `Section padding={0}` cancels `LayoutContent`'s padding

**What to build:** A user waiting for the first snapshot sees the waiting text inset 20px like every other Destination, instead of flush against the rail and the viewport edge.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: high
Screen: Cockpit shell
Source finding: shell.md Rendered evidence D1; corrects the "no-op wrapper" claim in Shell-F3 and in the Code health row of shell.md
Pass: first

## Acceptance criteria

- [ ] In the pre-first-snapshot state the waiting text's left edge sits at x=320 at 1440x900 and x=20 at 390x844. Proven by a browser render of the waiting state; no testid exists for the waiting text, so one would need adding.
- [ ] The signed-in Destinations are unchanged: `[data-testid="destination-slots"]` still opens Slots with its h1 at x=320. Proven by `npm run e2e:browser`.

## Problem

The pre-first-snapshot state is composed as `Layout` → `LayoutContent padding={6}` → `Section variant="transparent" padding={0}` → `Text` (`web/src/CockpitShell.tsx:268-278`). The `Section` is not a no-op: every `Section` escapes its parent's container padding with negative margins, `marginInlineStart/End: calc(-1 * var(--container-padding-inline-start))` plus a `:first-child` / `:last-child` block equivalent (`web/node_modules/@astryxdesign/core/src/Section/Section.tsx:66-77`, applied unconditionally at `Section.tsx:273`), so it cancels `LayoutContent padding={6}` and the text lands on the raw content edge.

The render proves it. `app-waiting-first-snapshot-1440.png`: the text sits at (302,6)–(463,15) against a content column that starts at x=300 and y=0. `app-waiting-first-snapshot-390.png`: the text sits at (0,54)–(163,63), flush to the viewport's left edge, 6px under the top bar. Every other Destination is inset 20px (`app-slots-1440.png` h1 at x=320).

This corrects the source audit, which called the wrapper at `web/src/CockpitShell.tsx:273` a no-op (Shell-F3 fix text and the Code health row of `findings/shell.md`).

## Reference

The scaffolded `shell-side-nav` composes its content as `Layout > LayoutContent padding={6} > VStack` with **no** `Section` (`templates/shell-side-nav/page.tsx:236-256`), and its padding is visible (`shell-side-nav-390.png` first bubble at x=24). Rubric Layout, "Astryx layout primitives express the visible structure, hierarchy, spacing and responsive behaviour without rebuilding the same patterns in raw containers or CSS."

Severity follows the render: D1 is a frame deviation from the template that the operator sees on the first screen of a cold Cockpit, and it is the only Destination-like surface in the app with zero inset.

## Fix

Delete the `Section variant="transparent" padding={0}` wrapper at `web/src/CockpitShell.tsx:273` so `LayoutContent padding={6}` applies to the `Text`, giving the 20px inset every other Destination has. `Section` is then unused in `CockpitShell.tsx` only if the expanded rail footer's `Section` (`web/src/CockpitShell.tsx:199`) also goes, check the import at `web/src/CockpitShell.tsx:11` before removing it.

If issue 04 (loading surfaces) lands, its `Center` + `Spinner` composition replaces this whole `Layout`/`LayoutContent`/`Section` chain and this issue is closed by it; until then this fix stands on its own.

## Behaviour change

Yes, visually. Before: the waiting text is flush against the rail and the viewport edge. After: it is inset 20px like every other Destination.

## Verify

Re-render the pre-first-snapshot state at 1440×900 and 390×844 and confirm the text's left edge moves from x=302 to x≈320 at 1440 and from x=0 to x≈20 at 390.

## Not verified

Whether `LayoutContent padding={6}` alone matches the template's inset in every theme spacing override, the local `tuxpool` theme overrides `--spacing-3/4` and element sizes, and theme is out of scope (spec decision 9). No product build, type check or test was run.
