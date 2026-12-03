# 16: Production live acceptance

**What to build:** With a real deploy and real pool credentials, prove the cockpit and the supervisor behave as the spec requires in production. This is the operator-run acceptance from the spec.

**Blocked by:** 06 (Supervisor obeys config and intent), 12 (Slot controls: drain and rotate), 15 (Cockpit browser scenario).

**Status:** ready-for-human

- [ ] Deploy only when all GitHub checks are green.
- [ ] Two real slots run. Stop one through the cockpit and see the ack.
- [ ] Run the supervisor manually and confirm it skips the stopped slot. Let one scheduled cycle pass and confirm the slot stays stopped.
- [ ] Rotate a real exit and confirm the old address is gone and one change is spent.
- [ ] Run the browser scenario against production and record the result.
- [ ] The Astryx doctor passes on the delivered build.
