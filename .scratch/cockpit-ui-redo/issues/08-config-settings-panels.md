# 08: Rebuild Config as settings panels

**What to build:** Config becomes the shipped settings-panels page: an Inventory section and
a Defaults section behind one section navigator, editing in place, with Save and Cancel in a
toolbar and a toast when a save succeeds. Validation comes from the shared bounds shipped in
01, and errors look like errors.

**Blocked by:** 01, 03.

**Status:** ready-for-agent

- [ ] Inventory and Defaults are separate panels reachable from the section navigator.
- [ ] Adding a slot appends it, shows "waiting for supervisor" with a start-now action, and
      does not dispatch.
- [ ] Removing a slot asks for confirmation that names it.
- [ ] Country, roots, branch, hold minutes and max cycles edit in place.
- [ ] Save persists the change and raises the template's toast; Cancel discards the draft.
- [ ] Out-of-range input is rejected with a specific message, rendered as field status rather
      than bare supporting text.
- [ ] Field descriptions and rejection messages both come from the shared bounds.

