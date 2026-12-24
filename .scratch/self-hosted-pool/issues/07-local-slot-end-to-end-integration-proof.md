# 07: Local Slot end-to-end integration proof

**What to build:** A documented local Docker integration check builds the Runner image, starts the Node server against a temporary SQLite data folder, and launches a local Runner container for the configured Slot through the local Docker launcher. The check confirms the container starts with expected labels and capabilities, connects to the local Pool over HTTP and WebSocket, reports its Slot, and is configured to publish its Gateway through the existing outbound Tunnel and route token flow to the existing Gateway relay without changing the relay or Router. Stop and drain remove the container, a server restart reaps an orphaned Runner container, and a failed start is observable as a named failure in the Snapshot and Commands.

**Blocked by:** 06

**Status:** ready-for-agent

## Acceptance criteria

- [ ] `npm run verify:local-runner` builds the Runner image, starts the Node server on temporary SQLite state and launches a local Runner container for the configured Slot.
- [ ] The check asserts the container has the expected labels and `NET_ADMIN`, `SYS_ADMIN` and `/dev/net/tun` capabilities, connects to the local Pool over HTTP and WebSocket, and sends a Runner report visible in the Snapshot.
- [ ] With relay settings supplied, the Runner is configured to publish its Gateway through the existing outbound Tunnel and route token flow to the existing Gateway relay, with no relay or Router change.
- [ ] Stop and drain remove the Runner container, a server restart leaves no orphaned Runner container, and a failed container start appears as a named failed Command or Slot state.
- [ ] `npm test`, `npm run lint` and `npm run verify:local-runner` pass.
