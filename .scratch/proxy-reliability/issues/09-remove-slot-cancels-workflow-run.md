# 09: Removing a Slot cancels its GitHub workflow run

**What to build:** Removing a Slot cancels its queued or in-progress GitHub workflow run through the existing GitHub API client seam. The cancel selects only the run correlated to that Slot by run id or display title, whether or not a Runner socket is attached. A cancel failure such as an API error, rate limit, or missing run is logged without credentials and never blocks Slot removal. Removal still returns success and leaves no Slot record, and a late Runner from the cancelled run cannot resurrect the removed Slot.

**Blocked by:** 08

**Status:** resolved

- [x] Removing a Slot with an attached Runner cancels the GitHub workflow run correlated to that Slot by run id or display title.
- [x] Removing a Slot with no attached Runner but a queued or in-progress run cancels that run through the existing GitHub API client seam.
- [x] The cancel targets only the run for the removed Slot and does not cancel another Slot's run.
- [x] An API error, rate limit, or missing run during cancel is logged safely without credentials, removal still succeeds, and no Slot record remains.
- [x] A late Runner from the cancelled run is refused or stopped and the removed Slot does not reappear in Config or the Snapshot.
- [x] `npm test`, `npm run verify:worker`, and `npm run lint` pass, covering cancel success, cancel failure, no attached Runner, and late Runner refusal through the injected GitHub API seam.


## Comments

- 2026-12-22: Implemented on branch `proxy-reliability/09-remove-slot-cancels-workflow-run` at `751bd84a`, merged into `proxy-reliability-integration`. Slot removal now cancels the correlated GitHub workflow run by stored run id or live display title for only that slot, logs failures without credentials, still succeeds and leaves no slot record, and keeps late runners refused. Checks: `npm test` (1069 pass), `npm run verify:worker` (103 checks) and `npm run lint` passed.
