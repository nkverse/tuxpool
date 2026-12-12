# 66: The Commands empty state uses `EmptyState isCompact` on a full page, shrinking its type and its measure

**What to build:** The empty command log renders at the default empty-state size, like the sibling Destinations, instead of the compact variant.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Commands
Source finding: Commands-F4; commands.md Rendered evidence E1, E2
Pass: second

## Acceptance criteria

- [ ] In the empty Commands Destination at 1440x900, `[data-testid="commands-empty"]` renders at the default variant's type scale (title 12px, description 10px). Proven by a browser render of the empty state.
- [ ] `[data-testid="commands-empty"]` still resolves. Proven by `npm run e2e:browser`.

## Problem

`web/src/CommandLog.tsx:62-67` renders the empty log as
`<EmptyState isCompact title="No commands yet" description="…" data-testid="commands-empty" />`,
where both sibling Destinations use the default variant
(`web/src/SlotTable.tsx:750-761`, `web/src/ExitTable.tsx:1048-1053`). The Commands content region is
a full page (`web/src/CommandLog.tsx:60`), not the constrained area `isCompact` is for.

E1 measures the swap in the render: in `app-commands-empty-1440.png` the title cap height is 10px
(y 109→118) and the description's is 8px, against 12px and 10px for the default variant in the same
theme (`app-exits-empty-1440.png`). That is `EmptyState`'s own `isCompact` switch to
`--text-label-size` / `--text-supporting-size`.

E2 adds the mechanism, which is why the fix is "type scale **and** measure", not type scale alone:
`isCompact` also adds inline padding to the container, which narrows the description's measure and
contributes to the three-line wrap (E2's reading of `app-commands-empty-1440.png`: a ~340px measure
against the default variant's 360px). The padding is a render reading; the compiled StyleX class
behind it (`web/node_modules/@astryxdesign/core/dist/EmptyState/EmptyState.js:38-43`, applied at
`:87`) cannot be read back as a token.

## Reference

- `astryx component EmptyState --dense`
  (`web/node_modules/@astryxdesign/core/dist/EmptyState/EmptyState.d.ts`), `isCompact`: "Use compact
  variant for constrained spaces with reduced spacing"; `actions` is "laid out horizontally by
  default, stacked vertically when `isCompact`".
- `table-page` renders the default variant (`pages/table-page/page.tsx:941-951`), though that state
  was never on screen in the render pass (E3, template side `not captured`), so the comparison here
  is app-internal (`app-commands-empty-1440.png` against `app-exits-empty-1440.png`, same theme).

## Fix

Drop `isCompact` from `web/src/CommandLog.tsx:63`. Keep `title`, `description` and
`data-testid="commands-empty"`, the scenario waits on that id
(`scripts/cockpit-scenario.mts:1181`).

```tsx
<EmptyState
  title="No commands yet"
  description="Issued commands appear here with their delivery status and the runner's result. Use the Start, Stop, Drain or Rotate actions on a slot."
  data-testid="commands-empty"
/>
```

The description's one-word orphan is a separate problem (issue 68), and a next-step control is a
separate decision (issue 67).

## Behaviour change

Yes. The empty state grows to the default variant's type scale (title cap height 10px → 12px,
description 8px → 10px) and spacing, and its measure widens from ~340px to 360px. No copy, id or
structure changes.

## Verify

- Re-render the empty Commands destination at 1440×900 and compare the title and description cap
  heights against `app-exits-empty-1440.png` (12px / 10px).
- Confirm `data-testid="commands-empty"` still resolves (`scripts/cockpit-scenario.mts:1181`).

## Not verified

- The empty state at 390 was never rendered (E5).
- No rendered template empty state exists to compare against (E3, E4), so the "default variant is
  right" claim rests on the component docs plus the app-internal like-for-like.
- Placement was not scored: the block starts 37px below the header divider in
  `app-commands-empty-1440.png` against 60px in `app-exits-empty-1440.png`, so the two are not
  directly comparable (E4).
