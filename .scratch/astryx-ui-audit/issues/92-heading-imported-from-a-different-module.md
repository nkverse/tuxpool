# 92: `Heading` is imported from a different module than the siblings use

**What to build:** Config imports `Heading` from the same module its sibling Destinations use, and the headings render unchanged.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Config
Source finding: Config-F17
Pass: second

## Acceptance criteria

- [ ] The Config headings still render at the measured cap height (14px for "Configuration", "Inventory" and "Defaults"). Proven by a browser render of the Config Destination.
- [ ] `npm run lint` passes. Proven by `npm run lint`.

## Problem

`web/src/ConfigEditor.tsx:6` imports `Heading` from `@astryxdesign/core/Heading`, while the sibling Destinations import it
from `@astryxdesign/core/Text` (`web/src/SlotTable.tsx:12`, `web/src/CockpitShell.tsx:20`).

## Reference

- Both paths exist in 0.7.17: `component Heading --dense` documents `@astryxdesign/core/Heading` and `component Text
  --dense` documents `@astryxdesign/core/Text`, and both appear in the installed package exports. Nothing is broken; the
  module boundary is just inconsistent across the app.

## Fix

Import `Heading` from `@astryxdesign/core/Text` alongside `Text` at `web/src/ConfigEditor.tsx:6` and `:19`, and delete the
`@astryxdesign/core/Heading` import.

## Behaviour change

None.

## Verify

- Type-check passes and the headings render unchanged (cap height 14px for "Configuration", "Inventory" and "Defaults" in
  `app-config-1440.png` and `app-config-defaults-1440.png`).

## Not verified

- No build, type check or `astryx doctor --built` was run; the change is an import path only.
