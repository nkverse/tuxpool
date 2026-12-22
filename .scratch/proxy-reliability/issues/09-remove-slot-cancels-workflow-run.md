# 09: Removing a Slot cancels its GitHub workflow run

**What to build:** Removing a Slot cancels its queued or in-progress GitHub workflow run through the existing GitHub API client seam. The cancel selects only the run correlated to that Slot by run id or display title, whether or not a Runner socket is attached. A cancel failure such as an API error, rate limit, or missing run is logged without credentials and never blocks Slot removal. Removal still returns success and leaves no Slot record, and a late Runner from the cancelled run cannot resurrect the removed Slot.

**Blocked by:** 08

**Status:** ready-for-agent

- [ ] Removing a Slot with an attached Runner cancels the GitHub workflow run correlated to that Slot by run id or display title.
- [ ] Removing a Slot with no attached Runner but a queued or in-progress run cancels that run through the existing GitHub API client seam.
- [ ] The cancel targets only the run for the removed Slot and does not cancel another Slot's run.
- [ ] An API error, rate limit, or missing run during cancel is logged safely without credentials, removal still succeeds, and no Slot record remains.
- [ ] A late Runner from the cancelled run is refused or stopped and the removed Slot does not reappear in Config or the Snapshot.
- [ ] `npm test`, `npm run verify:worker`, and `npm run lint` pass, covering cancel success, cancel failure, no attached Runner, and late Runner refusal through the injected GitHub API seam.

