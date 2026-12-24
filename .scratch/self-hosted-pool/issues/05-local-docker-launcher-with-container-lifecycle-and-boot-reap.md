# 05: Local Docker launcher with container lifecycle and boot reap

**What to build:** The local Docker launcher becomes the default Slot launcher. Through an injected Docker client or Docker socket adapter it creates, labels, inspects and removes one Runner container per Slot, assigns a local run id, passes Slot name, run id and Slot settings, and records the container id in Slot state or attachment. Stop, Slot removal and Pool server boot remove or reap stale Runner containers so no orphan remains after a restart or crash. The Runner still does not resurrect itself; the Pool alarm remains the only thing that replaces a missing Runner. A launcher failure, Docker socket failure or failed container start appears as a named failed Command or Slot state in the Snapshot and Cockpit. The GitHub launcher stays selectable through env or config.

**Blocked by:** 04

**Status:** ready-for-agent

## Acceptance criteria

- [ ] The local Docker launcher is the default and creates, labels, inspects and removes one Runner container per Slot through the injected Docker client, passing Slot name, local run id and Slot settings and recording the container id.
- [ ] Fake Docker client tests prove container create, inspect and remove, expected labels, run id, missing container handling, failed create handling, stop and drain cleanup, Slot removal cleanup and boot-time stale container reap through Slot state and Commands.
- [ ] A stopped, removed or orphaned local Runner container is removed on stop, Slot removal and Pool server boot, and the Runner never resurrects itself.
- [ ] Docker socket and launcher failures appear as named failed Commands or Slot states in the Snapshot.
- [ ] The GitHub launcher remains selectable through env or config.
- [ ] Glossary and domain docs name the Slot launcher and distinguish local Docker launch from GitHub Dispatch.
- [ ] `npm test`, `npm run lint` and `npm run check:issues` pass.
