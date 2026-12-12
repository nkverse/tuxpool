# 75: `CommandsDestination` imports `./CommandLog` without the `.tsx` extension

**What to build:** Nothing is built here: the extensionless component import is one instance of a repo-wide import-shape question that the shell's ticket owns.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: low
Screen: Commands
Source finding: Commands-F9 (import half)
Pass: second

## Acceptance criteria

- [ ] No change is made to `web/src/CommandsDestination.tsx` for this finding. Proven by the ticket's `Status: wontfix` and by the owner it names.
- [ ] `npm run lint` stays green. Proven by `npm run lint`.

## Problem

`web/src/CommandsDestination.tsx:5` imports `"./CommandLog"` with no extension, where the sibling
component imports in the same directory use one (`web/src/SlotTable.tsx:57` imports
`"./CommandTimeline.tsx"`, `web/src/CommandLog.tsx:15` imports `"./CommandTimeline.tsx"`).

## Reference

This is one instance of a repo-wide problem that the shell audit already owns: issue
`13-mixed-import-extensions.md` ("`CockpitShell.tsx` mixes extensionless and `.ts` relative
imports") lists `web/src/CommandsDestination.tsx:5` by name among the four shapes of relative import
found in `web/src`. Per the spec's ownership rule, the duplicate belongs to the owning screen and
this copy names it.

## Fix

None here. Fix it in issue 13, which has to settle the shape for the whole of `web/src`, a
one-file change on Commands would make the mix worse, not better.

## Behaviour change

No.

## Verify

Not applicable, closed as a duplicate.

## Not verified

Nothing further; the claim is a direct read of `web/src/CommandsDestination.tsx:5` and of issue 13's
list.
