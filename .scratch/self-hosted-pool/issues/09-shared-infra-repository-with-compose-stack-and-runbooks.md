# 09: Shared infra repository with Compose stack, systemd unit and runbooks

**What to build:** A new `cipherlogs/infra` repository owns the shared deployment workflow. Its Docker Compose stack runs the tuxpool server service with a host data folder volume and builds the Runner image locally from source, with named networks, env layout and volumes designed so cpaa services can join later without renaming tuxpool services or moving its data. Machine-specific values live only in a gitignored env file and persistent SQLite state lives in the host data folder. `docker compose build` builds locally with no registry, and `docker compose up` boots the stack with the fresh default Slot `slot-0` desired running and auto-spawn disabled with maximum total Slots one, serves the Cockpit at `http://localhost:8787`, and starts a local Runner container. The repository also owns the systemd boot unit, Tailscale Serve instructions for private tailnet HTTPS access without a public port or Caddy, SQLite backup and restore instructions and command, optional GitHub launcher instructions, and cutover and decommission runbooks.

**Blocked by:** 03, 06, 07

**Status:** ready-for-agent

## Acceptance criteria

- [ ] `docker compose build` builds the tuxpool server and Runner images locally from source with no registry or push credentials.
- [ ] `docker compose up` starts the stack from a fresh clone plus a gitignored env file and host data folder, serves the Cockpit and live feed at `http://localhost:8787`, starts a local Runner container, and the Snapshot shows `slot-0` desired running with auto-spawn disabled and maximum total Slots one.
- [ ] Pool state survives a container restart, stopping the Slot removes its Runner container, and a server restart leaves no orphaned Runner container.
- [ ] The systemd boot unit starts the stack on host boot, and the env example and runbooks keep machine-specific values in the gitignored env file and state in the host data folder.
- [ ] The repository documents Tailscale Serve HTTPS access to the Cockpit on the private tailnet, the SQLite backup and restore command, optional GitHub launcher requirements, and cutover and decommission steps.
- [ ] The stack layout documents named networks, env layout and volumes so cpaa can join next without renaming tuxpool services or moving its data.
- [ ] `npm run pool:snapshot` and the browser read-only check pass against the local stack.
