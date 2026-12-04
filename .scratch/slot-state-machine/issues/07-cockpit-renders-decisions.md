# 07: The cockpit renders the server's decisions

**What to build:** The cockpit renders the snapshot's runtime state and accepted-actions list for every slot, and deletes its own action-permission rules. Labels, tones, enablement and disabled reasons all come from the server; every legacy state renders an equivalent picture, and the rotate dialog resolves its target from the snapshot.

**Blocked by:** 06

**Status:** ready-for-agent

## Context

After this wave the cockpit decides nothing about slot actions: it renders a label, a tone and a reason. `offline` disappears; its three meanings map to waiting for supervisor, `lost` and `stopped`. The browser scenario keeps its current identifiers because the table, the inspector and the dialogs keep their structure.

## Acceptance

- [ ] No slot-action permission logic remains in the cockpit; enablement and disabled reasons come from the snapshot.
- [ ] Waiting for supervisor, `building`, `holding`, `draining`, `stopping`, `stopped` and `lost` each render a distinct label and tone.
- [ ] Every legacy state maps to an equivalent label, tone and action set, and `offline`'s three meanings no longer share one rendering.
- [ ] The row and the inspector show how long a waiting slot has waited, from the published deadline.
- [ ] The drain control is unavailable while draining, matching the server.
- [ ] The rotate dialog resolves its target from the snapshot instead of holding a copied row.
- [ ] The browser scenario passes with its existing identifiers unchanged.
- [ ] No page or console errors during the scenario.

## Notes

The legacy phase projection from ticket 04 is removed here once nothing reads it.
