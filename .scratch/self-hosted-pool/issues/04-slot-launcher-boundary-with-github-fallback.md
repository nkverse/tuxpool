# 04: Slot launcher boundary with GitHub fallback

**What to build:** Pool core asks a Slot launcher to start a Runner, read run evidence and cancel a run instead of calling GitHub directly. The existing GitHub workflow dispatch, run-evidence read and run cancel move behind a GitHub launcher implementation and keep their current behavior and stubbed fetch tests. The launcher is selected by env or core config, with the existing GitHub token, repo, ref and workflow settings reused for the GitHub fallback. A launcher failure or failed start appears as a named failed Command or Slot state in the Snapshot and Cockpit instead of stalling silently. Domain docs stop treating GitHub Actions as the only Runner mechanism.

**Blocked by:** 01

**Status:** ready-for-agent

## Acceptance criteria

- [ ] Pool dispatch, run-evidence read and cancel go through the Slot launcher boundary, and GitHub launcher behavior still passes stubbed fetch tests for dispatch, evidence and cancel.
- [ ] Env or config selects the launcher, and the GitHub launcher remains selectable with the existing GitHub settings.
- [ ] Fake-launcher core tests assert start, stop, drain, rotate, failed start and missing Runner behavior through Slot state, Commands and the Snapshot.
- [ ] A launcher failure produces a named failed Command or Slot state visible in the Snapshot rather than a silent stall.
- [ ] Glossary and domain docs update Slot, Runner, Supervisor and Dispatch entries where they assume GitHub Actions is the only launch mechanism.
- [ ] `npm test`, `npm run lint` and `npm run check:issues` pass.
