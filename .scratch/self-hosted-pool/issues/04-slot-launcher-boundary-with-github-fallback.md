# 04: Slot launcher boundary with GitHub fallback

**What to build:** Pool core asks a Slot launcher to start a Runner, read run evidence and cancel a run instead of calling GitHub directly. The existing GitHub workflow dispatch, run-evidence read and run cancel move behind a GitHub launcher implementation and keep their current behavior and stubbed fetch tests. The launcher is selected by env or core config, with the existing GitHub token, repo, ref and workflow settings reused for the GitHub fallback. A launcher failure or failed start appears as a named failed Command or Slot state in the Snapshot and Cockpit instead of stalling silently. Domain docs stop treating GitHub Actions as the only Runner mechanism.

**Blocked by:** 01

**Status:** resolved

## Acceptance criteria

- [x] Pool dispatch, run-evidence read and cancel go through the Slot launcher boundary, and GitHub launcher behavior still passes stubbed fetch tests for dispatch, evidence and cancel.
- [x] Env or config selects the launcher, and the GitHub launcher remains selectable with the existing GitHub settings.
- [x] Fake-launcher core tests assert start, stop, drain, rotate, failed start and missing Runner behavior through Slot state, Commands and the Snapshot.
- [x] A launcher failure produces a named failed Command or Slot state visible in the Snapshot rather than a silent stall.
- [x] Glossary and domain docs update Slot, Runner, Supervisor and Dispatch entries where they assume GitHub Actions is the only launch mechanism.
- [x] `npm test`, `npm run lint` and `npm run check:issues` pass.

## Comments

- 2026-12-25: Resolved on branch `self-hosted-pool/04-slot-launcher` at commit `ae44b1c507449da7e794966b111f9024a66b1e44`.
- The Slot launcher contract lives in `src/pool/launcher.ts` with `start`, `readRunEvidence` and `cancel`. `PoolCoreOptions.launcher` injects a launcher for tests, and `TUXPOOL_SLOT_LAUNCHER` selects the launcher; GitHub remains the default here, and an unsupported name fails the start as a named Command and lost Slot.
- GitHub workflow dispatch, run-evidence read and cancel moved behind the GitHub launcher with the existing `GITHUB_DISPATCH_TOKEN`, `GITHUB_REPO`, `SLOT_WORKFLOW`, `GITHUB_REF` and `GITHUB_API_BASE` settings.
- Fake-launcher core tests in `src/pool/launcher.test.ts` cover start, stop, drain, rotate, failed start, missing Runner evidence, launcher selection and removal cancel through Slot state, Commands and Snapshot.
- `npm test`: pass (1368 tests, 0 fail; `src/pool/launcher.test.ts` 9 pass).
- `npm run lint`: pass (typecheck, worker and web typechecks, test typecheck, knip, canonical check).
- `npm run check:issues`: pass.
