# 01: One source of truth for validation bounds

**What to build:** The slot start popover and the config editor stop restating the same
roots, branch, hold-minutes and max-cycles ranges. Both read one shared set of bounds, so a
field description, an input limit and a rejection message can never disagree. Operator-visible
behaviour is unchanged.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] Both the start popover and the config panels render their field descriptions from the
      shared bounds rather than literal strings.
- [ ] Values outside the shared bounds are rejected with the same messages as today.
- [ ] The existing pure model test for this decision logic covers the shared bounds and
      passes.
- [ ] No user-visible change to any form, popover or panel.

