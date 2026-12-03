# 07: Rebuild Commands as a timeline

**What to build:** The Commands destination renders the pool-wide command log as the shipped
activity timeline instead of a table, keeping the same fields, ordering and status wording.

**Blocked by:** 03.

**Status:** ready-for-agent

- [ ] Each entry shows time, action, slot, issuer, status and result.
- [ ] Ordering and status wording are exactly as today.
- [ ] `delivered` and `acked` both remain legible as distinct states.
- [ ] An empty log renders the template's empty state with guidance, not a blank pane.

