# 10: Extend browser acceptance to the rebuilt cockpit

**What to build:** The existing browser scenario, which already drives the real worker over
HTTP and WebSocket, is extended to walk the new UI end to end: sidebar navigation, the slot
inspector, a stop that reaches `acked`, a start that dispatches, a config save, and the
narrow-width drawer. This is the acceptance gate for the whole redo.

**Blocked by:** 03, 04, 05, 06, 07, 08, 09.

**Status:** ready-for-agent

- [ ] The scenario logs in and reaches Slots, Exits, Commands and Config through the sidebar.
- [ ] It asserts the slot and exit tables render from live data.
- [ ] It opens a slot inspector, issues stop, and sees `delivered` then `acked` inside the
      inspector.
- [ ] It confirms the stopped desired state, then starts the slot and sees the dispatched
      result and the GitHub stub receiving a dispatch.
- [ ] It changes a default in Config, saves, and sees the save acknowledged.
- [ ] It repeats the navigation at a width below the template breakpoint and reaches every
      destination from the drawer.
- [ ] The run ends with no page error and no console error at either width.
- [ ] The Astryx doctor reports no warnings on the built output.
- [ ] Desktop and narrow-width screenshots are captured for operator review before redeploy.

