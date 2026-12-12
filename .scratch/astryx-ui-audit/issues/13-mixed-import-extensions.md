# 13: `CockpitShell.tsx` mixes extensionless and `.ts` relative imports

**What to build:** Relative imports across `web/src` are written one way, so the shell's import block reads consistently.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Cockpit shell
Source finding: shell.md, Code health row
Pass: first

## Acceptance criteria

- [ ] The chosen import shape is applied across `web/src` and the web type-check passes. Proven by `npm run lint`, which type-checks the web workspace.

## Problem

The shell's relative-import block uses three shapes at once: extensionless component imports (`web/src/CockpitShell.tsx:31-35`), extensionless module imports (`"./feed"` at `:36`, `"./use-live-feed"` at `:38`), and one module import with an explicit extension (`"./slot-table-model.ts"` at `:37`).

The mix is repo-wide, so the shell cannot settle it alone. `web/src` contains all of these:

- module imports with `.ts`, `web/src/use-live-feed.ts:3-4`, `web/src/main.tsx:10`, `web/src/SlotTable.tsx:58-64`, `web/src/ExitTable.tsx:49-56`, and most model modules;
- module imports without an extension, `web/src/main.tsx:9`, `web/src/App.tsx:9`, `web/src/SlotsDestination.tsx:7`, `web/src/SlotTable.tsx:65`, `web/src/LoginScreen.tsx:18`, `web/src/CockpitShell.tsx:36,38`;
- component imports without an extension, `web/src/main.tsx:8`, `web/src/App.tsx:7-8`, `web/src/SlotsDestination.tsx:5`, `web/src/ExitsDestination.tsx:5`, `web/src/CommandsDestination.tsx:5`, `web/src/ConfigDestination.tsx:3`, `web/src/CockpitShell.tsx:31-35`;
- component imports with `.tsx`, `web/src/SlotTable.tsx:57,59`, `web/src/CommandLog.tsx:15`.

So the same kind of import is written four ways, and `CockpitShell.tsx` is the file where the module-import split is most visible (`:36` and `:37` adjacent).

## Reference

Rubric Code health, "Public imports resolve, client boundaries are necessary, reachable states are handled, and no dead code or wrapper hides a finding." Every import here resolves; this is a consistency nit, not a defect.

## Fix

The shell-local edit for the module imports is unambiguous, make `web/src/CockpitShell.tsx:36` and `:38` match `:37`:

```ts
import type { FeedStatus } from "./feed.ts";
import { useLiveFeed } from "./use-live-feed.ts";
```

Not `ready-for-agent` because the direction is a repo-wide convention question and the other files belong to other screens' audits: normalising module imports to `.ts` everywhere touches `main.tsx`, `App.tsx`, `SlotsDestination.tsx`, `SlotTable.tsx` and `LoginScreen.tsx`; the opposite normalisation would touch the majority. The component-import style is a second, separate question (`CockpitShell.tsx:31-35` extensionless against `SlotTable.tsx:57,59` with `.tsx`). A person should say which conventions the project keeps, and whether to enforce them with a lint rule rather than fixing instances by hand.

## Behaviour change

None.

## Verify

`npm run lint` and `tsc --noEmit` after the change; no render is needed.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

`npm run lint`, `tsc --noEmit`, `npm test` and `astryx doctor --built .` were not run. Whether the project's bundler or lint config already has a preference was not inspected beyond the source.

## Decision

Decided in the implementation pass (user delegated): Normalise every relative import in web/src to
the explicit target extension, using a codemod over the remaining extensionless imports and no new
lint rule. Verify with lint type-checking and tsc with no emit, with no render needed.
