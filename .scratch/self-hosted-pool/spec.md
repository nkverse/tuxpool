# Self-hosted pool

Status: ready-for-agent

## Problem Statement

Tuxpool's control plane runs on Cloudflare as a Worker and a single Durable Object, with Workers Logs enabled. That runtime now exceeds the free daily limits when a Slot runs continuously: the new exit-fill step scans thousands of free-feed candidates per pass and reports one verdict per candidate, every held Exit is re-registered every 30 seconds, and every Pool mutation persists state and broadcasts a Snapshot. On 23 and 24 December 2026 the Worker and Durable Object crossed 100,000 requests per day and the combined invocation log events crossed 200,000 per day, so Cloudflare returned HTTP 500 for Pool API calls, the Cockpit and snapshot tools stopped working, and the account received daily limit emails.

The operator wants tuxpool to run on their own computer instead of Cloudflare so the project stays free. Later they will buy dedicated servers and want every project deployable on any Linux machine with a container-based workflow. The cpaa Consumer runs on the same computer and already talks to tuxpool only over its HTTP and WebSocket protocol, so the move must keep that integration working. Leaving Cloudflare also means the Slot compute, which currently depends on GitHub Actions dispatch and evidence checks, must work without GitHub in the critical path.

## Solution

Replace the Cloudflare Worker and Durable Object with one self-hosted Node server that runs the existing Pool core, HTTP and WebSocket edge, and Cockpit from a single container, persists the Pool state in SQLite on a mounted data folder, and runs its reconcile alarm on an in-process timer. The server binds loopback, cpaa reaches it at the local URL, and the operator opens the Cockpit through Tailscale Serve HTTPS on the private tailnet.

Slot runners become local containers launched on demand by the Pool server through the Docker socket, using the existing runner process, Gateway and Tunnel code. The GitHub Actions dispatch path stays available behind a launcher option as an optional fallback. The existing Gateway relay on the tuxpool-relay host stays in place for this phase. Default pool settings are one operator-declared Slot that starts running when the stack boots, with auto-spawn disabled.

The migration also fixes the exit-fill hot path: candidates are probed within a capped, rotating feed window, and verdicts are sent in batches that the Pool applies in one persist and one Snapshot broadcast. The cpaa-facing protocol, auth, tickets, cookies and snapshot schema 10 stay frozen so cpaa only changes its pool URL and consumer token. A new small infra repository owns the shared Docker Compose stack, systemd boot unit, env examples and runbooks, with tuxpool first and cpaa joining the stack next. After the local stack and a cpaa lease are verified, Cloudflare deployment code and dependencies are removed and the old Worker and Durable Object are disabled.

## User Stories

1. As the operator, I want to start tuxpool with `docker compose up` on my computer, so that the Pool runs without a Cloudflare account or Cloudflare credentials.
2. As the operator, I want the Pool state to survive a container restart or host reboot, so that configured Slots, intent, commands, Leases, exit records and Settings are not lost.
3. As the operator, I want the Pool state stored in one SQLite file on an obvious host folder, so that I can back it up and restore it by copying one file.
4. As the operator, I want the server to run its reconcile alarm on a timer and resume catch-up after boot, so that a missing Runner is replaced and expired Leases and exits are cleaned up without a Cloudflare alarm.
5. As the operator, I want the Cockpit reachable over HTTPS through Tailscale Serve on the private tailnet, so that login cookies and the live feed work from any of my tailnet devices without opening a public port.
6. As the operator, I want to open the Cockpit at `http://localhost:8787` on the host as well, so that local use does not depend on Tailscale being up.
7. As the operator, I want the Slots, Exits and Config Destinations, Inspectors, Slot controls, command log and live feed to behave as they do today, so that moving off Cloudflare does not cost me Cockpit features.
8. As the operator, I want my Session login, Session cookie, UI tickets and runner tickets to keep working with the same authentication rules, so that moving the server does not open a new auth surface.
9. As the operator, I want the server to bind loopback only by default, so that the Pool is not exposed on LAN or public interfaces unless I add a front door deliberately.
10. As the operator, I want one configured Slot (`slot-0`) to be desired running when the stack boots, so that cpaa has supply whenever the computer is on.
11. As the operator, I want auto-spawn disabled and the maximum total Slots bounded to one by default, so that one local machine never starts several heavy runners unexpectedly.
12. As the operator, I want to start, stop, drain and rotate the Slot from the Cockpit or the pool command tool, and have those commands reach a local Runner and be acknowledged, so that I keep full control of the pool.
13. As the operator, I want stopping or draining a Slot to remove its local Runner container and leave no orphaned containers after a server restart or crash, so that resources are not leaked.
14. As the operator, I want the Pool server to launch a local Runner container through the Docker socket with only the capabilities that runner needs, so that VPN Gate and netns work without running the whole stack privileged.
15. As the operator, I want the runner image to include the VPN Gate dependencies (OpenVPN, microsocks, network namespace and firewall tools) and the runner code, so that a local Slot can select egress, hold exits and publish its Gateway without installing packages on the host.
16. As the operator, I want a local Runner to connect to the local Pool over HTTP and WebSocket and to keep its Gateway tunnel to the existing Gateway relay, so that consumers can dial the same stable endpoint as today.
17. As the operator, I want a launcher failure, Docker socket failure or failed container start to appear as a named failed command or Slot state in the Cockpit, so that a broken launcher is visible instead of silently stalling the pool.
18. As the operator, I want to switch the Slot launcher to the existing GitHub Actions dispatch path with an env or config setting, so that I keep the proven remote-runner fallback if local runners cannot work.
19. As the operator, I want the default GitHub-disabled path to need no GitHub secrets or GitHub tokens, so that a clone of the repos plus one env file runs the stack.
20. As the cpaa Consumer, I want the same HTTP routes, WebSocket messages, auth rules, lease format, stable endpoint and snapshot schema 10, so that cpaa only changes its pool URL and consumer token to use the self-hosted Pool.
21. As the cpaa Consumer, I want Leases to be issued, routed through the Gateway relay and reported lost exactly as before, so that campaign workers do not know the control plane moved.
22. As the operator, I want a cpaa lease to be proven against the local stack before cutover, so that I know the consumer path works end to end.
23. As the operator, I want exit-fill probes to rotate through a capped feed window of about 500 candidates per pass instead of scanning 7,000 to 13,000 candidates every pass, so that external probe traffic and runner network use drop by an order of magnitude while new exits are still discovered over time.
24. As the operator, I want exit-fill verdicts sent in batches, and the Pool to apply each batch in one persist and one Snapshot broadcast, so that request count, storage writes and WebSocket fan-out drop without changing which candidates pass or fail.
25. As the operator, I want the Pool to still accept single verdict reports, so that an older optional GitHub runner keeps working during migration.
26. As the operator, I want the Pool to keep the existing broadcast and persistence semantics for every other mutation, so that Cockpit snapshots stay truthful while traffic drops.
27. As the operator, I want the database document version and load migrations preserved, so that a future state shape change has the same upgrade path as today.
28. As the operator, I want a documented backup and restore command for the SQLite state, so that I can recover configured Slots and settings after a mistake.
29. As the operator, I want one infra repository to own the Compose stack, systemd boot unit, env example and runbooks, and each app repository to own its Dockerfile, so that any future Linux machine can clone, configure one env file and build locally.
30. As a future server owner, I want the stack to be built locally from source with `docker compose build`, so that no image registry or push credentials are required for deployment.
31. As a future server owner, I want machine-specific values only in a gitignored env file and persistent state in a host data folder, so that the same Compose files work on my desktop and on dedicated servers.
32. As the operator, I want the old Cloudflare Worker and Durable Object to be disabled as part of cutover, so that the Pool does not resume dispatching Slots and spending the daily limit after the UTC reset.
33. As the operator, I want Cloudflare deploy configuration, scripts, bindings and the wrangler dependency removed once the Node server is verified, so that the repo no longer suggests Cloudflare is a supported runtime.
34. As a developer, I want `npm test`, `npm run lint`, the HTTP and WebSocket parity check, the browser Cockpit scenario and the Astryx doctor to pass against the Node server with a temporary SQLite file, so that the new runtime is proven by the same seams as the Worker.
35. As a developer, I want the existing fake-context unit tests for the Pool state machine to keep passing unchanged, so that runtime extraction is proven not to alter Pool behavior.
36. As a developer, I want a restart-persistence check that mutates config and exits, restarts the server process against the same SQLite file, and asserts the Snapshot and alarm survive, so that durability is proven at the process boundary.
37. As the operator, I want the container logs to be the only application logging surface, so that there is no Workers Logs dependency and no daily observability quota.
38. As the operator, I want the shared stack designed so cpaa can join it next without reshaping the Compose stack, so that my next migration step is additive.

## Implementation Decisions

- Extract the Durable Object class into a runtime-agnostic Pool core with the existing state machine, `fetch`, alarm and WebSocket handler logic unchanged. Keep the state document shape, version 2, load migrations, prune rules, spawning rules, Lease logic and command lifecycle identical.
- Define a small runtime adapter contract for the Pool core: storage `get`/`put` for the single `pool` document, alarm read/write, a single-writer critical section replacing `blockConcurrencyWhile`, WebSocket accept/get/attachment access, and the request handler surface. The core must not import Cloudflare runtime types.
- Build a Node 22 TypeScript adapter as one process: HTTP server over the existing edge routing, WebSocket upgrade and message handling, static serving for the built Cockpit, and startup wiring that loads state, runs constructor reconciliation, persists and arms the timer. Bind `127.0.0.1:8787` by default and allow the bind host and port to be overridden by env.
- Reuse the existing edge route table, header sanitization, role and slot claim headers, auth, Session cookie, UI and runner ticket minting, ticket verification, origin checks, exit-fill candidate endpoint and CORS behavior. Do not invent a second auth path.
- Persist the state document in SQLite on a mounted data folder with write-ahead logging and an atomic transaction per persist. Keep persistence behind an interface so an alternative store remains possible later. Preserve the full-document write behavior for this migration.
- Replace the Durable Object alarm with an in-process timer targeting the earliest of the reconcile interval, Slot deadlines, command ack deadlines and Lease expiry, re-armed after every persist and alarm pass. On boot, run catch-up reconciliation immediately if the stored alarm time is due or past.
- Freeze the cpaa-facing protocol: every HTTP route, WebSocket message, auth rule, Lease shape, Gateway address shape and Snapshot schema 10 stays unchanged. cpaa requires only `TUXPOOL_POOL_URL` and `TUXPOOL_CONSUMER_TOKEN` changes plus an API restart.
- Add a batched proxy-verdicts request that accepts an array of candidate verdicts and applies them in one Pool mutation, one state persist and one Snapshot broadcast. Keep the existing single-verdict request accepted for backward compatibility.
- Change exit-fill on the runner to accumulate verdicts and send them in bounded batches, and to cap and rotate the free-feed candidate window per pass to about 500 candidates by default, configurable by env. Keep Pool proxy-memory candidates first, keep the existing concurrency bound, and keep qualification criteria unchanged.
- Introduce a Slot launcher interface in the Pool core. Move the existing GitHub workflow dispatch, run-evidence read and run cancel behind a GitHub launcher implementation. Add a local Docker launcher implementation that creates, labels, inspects and removes one Runner container per Slot through an injected Docker client or Docker socket adapter.
- The local Runner container image runs the existing runner process and includes OpenVPN, microsocks, sudo, iptables and iproute2 on a Linux Node 22 base. Containers run with only the capabilities the runner needs (`NET_ADMIN`, `SYS_ADMIN` and `/dev/net/tun`), not full host privilege, and receive runner secrets and Slot identity through environment values and a mounted or entrypoint-written relay key file.
- The local launcher assigns a local run id, passes Slot name, run id and Slot settings, starts the container, records its container id in Slot state or attachment, and removes or reaps stale runner containers on stop, removal and server boot. The runner still does not resurrect itself; the Pool alarm remains the only thing that replaces a missing Runner.
- Select the launcher by env or core config. Default is the local launcher. The GitHub launcher remains selectable and reuses the existing GitHub token, repo, ref and workflow settings; it is documented as requiring a public reachable URL for GitHub-hosted Runners.
- Default fresh Pool configuration is one declared Slot named `slot-0` with intent running, maximum total Slots one, auto-spawn disabled, VPN tunnel cap unchanged at 32, and the existing hold and refill defaults. Operators can raise or change these through config or env. Auto-start is bounded by the declared Slot inventory.
- Keep the Gateway relay and Router behavior unchanged for this phase. Local Runner containers publish their Gateway through the existing outbound Tunnel and route token flow to the existing Gateway relay host.
- Fresh cutover: do not migrate the old Durable Object state. Seed config defaults, reuse the Tuxler credentials, relay token and relay key, and generate fresh local `POOL_TOKEN`, `LEASE_SECRET`, `TICKET_SECRET` and `CONSUMER_TOKEN` values in the infra env file. Discard old exits, Leases, proxies, commands and lifetime state.
- Create a new small infra repository, proposed name `cipherlogs/infra`, owning the Compose stack, per-service build wiring, systemd boot unit, env example, Tailscale Serve instructions, backup and restore instructions, optional GitHub fallback instructions, and cutover and decommission runbooks. Each app repo owns its Dockerfile.
- The shared Compose stack includes the tuxpool server service with its data volume and the runner image build. Design named networks, env layout and volumes so cpaa services can be added next without renaming tuxpool services or moving its data.
- Keep cpaa on its current run scripts for this spec. The only cpaa change is env configuration pointing at the local Pool and the new consumer token, followed by an API restart. Containerizing cpaa is the next piece of work.
- Serve the Cockpit through Tailscale Serve on the host's tailnet name forwarding to the local HTTP listener. Do not add Caddy in this migration. Document that an optional public front door would be needed only for the optional GitHub launcher.
- Remove Cloudflare runtime and deploy support after local verification: delete the Cloudflare Worker and Durable Object adapter, asset binding, observability config, Worker deploy script path and wrangler dependency, and replace wrangler-based local verification and browser scenario spawning with Node server spawning against a temporary SQLite data folder. Keep the Pool core unit tests with the fake runtime context.
- Update domain docs for the moved boundary: state-map persistence notes, runbooks and README deploy and checks sections, and glossary entries for Slot, Runner, Supervisor and Dispatch where they assume GitHub Actions as the only runner mechanism.
- Cutover sequence: build and start the local stack, run all local checks, open the Cockpit through Tailscale Serve, start the local Slot, prove a cpaa Lease end to end, then stop and decommission the old Cloudflare Worker and Durable Object so it cannot resume dispatching after the daily UTC reset. Only after that remove Cloudflare code and dependencies.

## Testing Decisions

- Good tests exercise observable behavior at a public surface or documented adapter boundary, not private helpers. Existing Pool core, edge and Cockpit behavior should be proven by the existing test suites and parity harnesses wherever possible.
- Seam 1, existing Pool core unit seam: keep the existing fake runtime context tests for storage, alarms, fake sockets and all Slot, Lease, command and auto-spawn behavior. These must pass with the core extracted and prove parity.
- Seam 2, HTTP and WebSocket parity seam: replace the Workers dev server in the edge check with the Node server process started against a temporary SQLite data folder. The existing edge check suite must pass unchanged for health, auth, sessions, tickets, registry routes, commands, config, exit-fill candidates, WebSocket live feed, runner sockets and command delivery.
- Seam 3, browser Cockpit seam: the existing browser Cockpit scenario must run against the Node server instead of Workers dev, keeping its login, Slots and Exits tables, Slot stop and start flow, Proxy health section, permanent Slot removal and add-back assertions. Run the Astryx doctor on built web output as today.
- Seam 4, new persistence and restart seam: start the server on a temporary SQLite file, mutate config and Slot intent and register test exits, stop the process, start a new process on the same file, and assert the Snapshot, config, intent and re-armed alarm are present. Also assert a clean restart with an expired Lease or past alarm runs catch-up reconciliation.
- Seam 5, exit-fill batching and cap seam: runner tests with a fake Pool client assert that candidate probes accumulate into bounded batches, that a pass stops at the configured candidate cap and rotation moves the window between passes, and that qualification decisions stay unchanged. Server tests assert a batched verdict request produces one state persist and one Snapshot broadcast, while the single-verdict request still works.
- Seam 6, new launcher seam: inject a fake Slot launcher in Pool core tests to assert start, stop, drain, rotate, failed start, missing container and boot reap behavior through Slot state and commands. Verify the real Docker launcher through a documented local integration check that builds the runner image and confirms a container starts with expected labels and capabilities, reaches the local Pool and cleans up on stop.
- GitHub fallback launcher tests keep using stubbed fetch for dispatch, run-evidence and cancel behavior.
- Checks that prove the spec: pinned Node preflight, lint including typecheck and web typecheck and unused code analysis, unit and model tests, the new Node server parity check, the browser Cockpit scenario, Astryx doctor on built web, issue tracker check, and the documented local Docker integration and cpaa Lease proof. Optional GitHub launcher tests use stubs and are not part of the default local check.
- A check that cannot run locally is reported as a failure to run, never as a pass. The spec is not done until the local stack has issued a cpaa Lease and the old Cloudflare path is disabled.

## Out of Scope

- Containerizing cpaa postgres, redis, api, web or worker in this spec. Only the cpaa env switch and restart are in scope; the shared stack is designed for cpaa to join next.
- Moving, containerizing or changing the Gateway relay or Router. The existing tuxpool-relay host stays in place for this phase.
- Provisioning dedicated servers, Ansible, Kubernetes, Docker Swarm, Nomad or multi-host orchestration.
- Public ingress, custom domains, Caddy, or any public exposure. Tailscale Serve private access is the only Cockpit front door in this spec.
- Container registry or GitHub Container Registry publishing. Images are built locally on each machine.
- Automated nightly backups. Backup and restore are documented manual operations.
- Migrating the old Cloudflare Durable Object state, exits, Leases, proxy memory or command log.
- Other Cloudflare projects such as voni.
- Redesigning the Pool protocol, auth model, Snapshot schema or Cockpit UX. Protocol and schema 10 are frozen.
- Redesigning exit-fill qualification criteria or removing feed fallback discovery entirely.
- A full production CI pipeline for the new infra repository beyond the checks named here.
- Running the stack on macOS, Windows or non-Linux hosts.

## Further Notes

- The original quota incident came from one continuously recycled Slot after the free-residential-exits deploy: exit-fill scanning roughly 7,000 to 13,000 feed candidates per pass and posting one verdict per candidate, plus every held Exit re-registering every 30 seconds, drove Worker and Durable Object requests to roughly 100,000 per day and combined log events to roughly 207,000 and 237,000. The batching and candidate-window fix cuts that hot path without changing what qualifies.
- The old Cloudflare Durable Object is currently returning HTTP 500 once its daily cap is hit, but its alarm and state remain and it will resume dispatching `slot-0` after the UTC daily reset until it is disabled. Cutover must disable it, not just ignore it.
- GitHub-hosted runners were originally useful for fresh egress IPs, but production egress is now selected before Tuxler login from VPN Gate nodes or free proxy feeds, so the runner VM's own IP is no longer the Tuxler bucket egress. The remaining reasons to keep GitHub as an optional launcher are a disposable Linux VM with sudo, TUN and netns, and free public-repo Actions minutes.
- A suitable relay SSH private key already exists on the desktop as `tuxpool_relay_ed25519`, and the current env file has the Tuxler credentials and relay token. GitHub secret values cannot be read back, which is why fresh local Pool secrets are generated for cutover.
- Suggested implementation order: extract Pool core and adapter contract, build Node server with SQLite and parity checks, add local launcher and runner image with Compose, apply exit-fill batching and cap, then remove Cloudflare support and record cutover. cpaa containerization is the follow-up spec.
- Tailscale Serve on the host provides `https://cipherlogs-arch.tail6c17f4.ts.net` for the Cockpit while cpaa and local tools use `http://127.0.0.1:8787`. The host's existing tailnet and relay host are already reachable; no firewall changes or public ports are required.
