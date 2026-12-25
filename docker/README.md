# Container images

Both images build locally from source with no registry or push credentials.
Run the commands from the repository root.

## Build

```bash
docker build -f docker/server.Dockerfile -t tuxpool-server:latest .
docker build -f docker/runner.Dockerfile -t tuxpool-runner:latest .
```

The server image builds the Cockpit in a separate stage and runs the Node
server on Node 22. The runner image builds on `node:22-bookworm-slim` and
contains the existing runner process plus OpenVPN, microsocks, sudo, iptables,
iproute2, the OpenSSH client, procps and CA certificates.

## Server image

The server binds loopback by default and stores SQLite under `/data`:

```bash
mkdir -p data
docker run --rm \
  -e POOL_TOKEN=... \
  -e LEASE_SECRET=... \
  -e TICKET_SECRET=... \
  -v "$PWD/data:/data" \
  -v /var/run/docker.sock:/var/run/docker.sock \
  tuxpool-server:latest
```

The default listener is `127.0.0.1:8787`. Inside a container that loopback
address is reachable only from the same network namespace, so either run the
server with `--network host` (or Compose `network_mode: host`) or override
`TUXPOOL_BIND_HOST=0.0.0.0` and publish the port to host loopback with
`-p 127.0.0.1:8787:8787`. No `.env` file or credential is baked into the image.

Environment overrides:

| Variable | Default | Meaning |
|---|---|---|
| `TUXPOOL_BIND_HOST` | `127.0.0.1` | Listener interface. |
| `TUXPOOL_BIND_PORT` | `8787` | Listener port. |
| `TUXPOOL_DATA_DIR` | `/data` | Folder holding `tuxpool.sqlite`. |
| `TUXPOOL_SLOT_LAUNCHER` | `local` | Slot launcher; `github` selects the workflow fallback. |
| `TUXPOOL_RUNNER_IMAGE` | `tuxpool-runner:latest` | Runner image used by the local launcher. |
| `TUXPOOL_SERVER_ID` | `local` | Label identifying this server for container reap. |
| `TUXPOOL_POOL_ID` | `tuxpool` | Label identifying this Pool's containers. |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | Docker Unix socket for the local launcher. |
| `DOCKER_HOST` | unset | `unix://` path fallback when `DOCKER_SOCKET` is unset. |

The server also needs the Pool secrets (`POOL_TOKEN`, `LEASE_SECRET`,
`TICKET_SECRET`, optional `CONSUMER_TOKEN`) and the Runner settings it passes
to launched containers (`TUXPOOL_POOL_URL`, `TUXPOOL_POOL_TOKEN`,
`TUXPOOL_LEASE_SECRET`, `TUXPOOL_RELAY_*`, `TUXLER_USERNAME`, `TUXLER_PASSWD`).
Supply them at run time; they are never part of an image layer.

## Runner image

The launcher creates each Runner container with only:

- `CapAdd`: `NET_ADMIN`, `SYS_ADMIN`
- device `/dev/net/tun`
- `RestartPolicy`: `no`
- no `Privileged` flag

The local launcher defaults to host networking so a Runner reaches a
loopback-bound local Pool at `TUXPOOL_POOL_URL=http://127.0.0.1:8787` and its
Gateway can bind host loopback for the relay tunnel. Set
`TUXPOOL_RUNNER_NETWORK_MODE` to override it (for example `bridge`), and
`TUXPOOL_RUNNER_EXTRA_HOSTS` (comma-separated) for entries such as
`host.docker.internal:host-gateway`. Bridge mode needs the Pool listener
reachable from the container, so the server cannot stay on container loopback
alone in that layout.

`TUXPOOL_RUNNER_SECURITY_OPT` passes comma-separated Docker security options.
On hosts whose default AppArmor profile denies `ip netns add` (the
`mount --make-shared /run/netns` step) even with `SYS_ADMIN`, set
`TUXPOOL_RUNNER_SECURITY_OPT=apparmor=unconfined`; the container still has only
`NET_ADMIN`, `SYS_ADMIN` and `/dev/net/tun` and never `Privileged`.

The container receives Slot identity and settings through env:
`TUXPOOL_SLOT`, `TUXPOOL_RUN_ID`, `GITHUB_RUN_ID`, `TUXPOOL_POOL_URL`,
`TUXPOOL_POOL_TOKEN`, `TUXPOOL_LEASE_SECRET`, `TUXPOOL_RELAY_*`, Tuxler
credentials and the start parameters (`TUXPOOL_COUNTRY`, `TUXPOOL_ROOTS`,
`TUXPOOL_BRANCH`, `TUXPOOL_HOLD_MINUTES`, and the other Pool settings).

Relay SSH key:

- Pass `TUXPOOL_RELAY_SSH_KEY` as an env value and optionally
  `TUXPOOL_RELAY_KEY_PATH` (default `/run/tuxpool/relay_key`). The entrypoint
  writes the key to a mode-600 file, exports `TUXPOOL_RELAY_KEY_PATH` for the
  runner, unsets the raw key variable and never logs or echoes it.
- Alternatively mount a mode-600 key file at `TUXPOOL_RELAY_KEY_PATH` and omit
  `TUXPOOL_RELAY_SSH_KEY`.

The runner process needs root inside the container for its `sudo -n` calls to
`ip`, `iptables`, `openvpn` and `microsocks`; the restricted capability and
device set above is what bounds it, not a container user switch.

## Local Runner integration check

Run from the repository root with Docker reachable and `/dev/net/tun` present:

```bash
npm run verify:local-runner
```

The check first builds the production Runner image from
`docker/runner.Dockerfile` as `tuxpool-runner:verify-local-base-<pid>`, then
builds a temporary probe overlay image `tuxpool-runner:verify-local-<pid>`
`FROM` it that copies `scripts/runner-probe.mts` over `scripts/runner.mts`. It
starts the Node server process on a free loopback port with a temporary SQLite
data folder and launches one local Runner container for `slot-0` through the
local Docker launcher using the overlay image. The production image contains no
probe file and no command override env seam; the container keeps the production
`node --import tsx scripts/runner.mts` default command. The deterministic
in-container probe exercises the real image entrypoint, the Pool registry over
HTTP, the Pool ticket HTTP route and SlotChannel WebSocket, sends a holding
Runner report and acknowledges stop and drain commands. It spends no Tuxler
changes and needs no Tuxler or production relay credentials.

The check asserts through Docker inspect, the Snapshot and container logs:

- expected labels, production `Cmd` for `scripts/runner.mts`, host networking,
  `RestartPolicy: no`, `NET_ADMIN` and `SYS_ADMIN` as the only added
  capabilities, the `/dev/net/tun` device and no `Privileged` flag;
- the entrypoint writes the relay key file mode 600, unsets the raw key env and
  logs no credential, while HTTP and WebSocket connect and the Runner report
  appears in the Snapshot;
- with relay settings supplied, the container receives the `TUXPOOL_RELAY_*`
  host, user, port, stable endpoint, admin port, route token, key path, route
  port range, deadline and tunnel host settings, and the report carries the
  stable relay Gateway; no relay or Router code changes;
- stop and drain reach the container, are acknowledged and remove the
  container; a server restart reaps a labeled orphan container; and a missing
  Runner image appears as a named failed Command and lost Slot.

The check proves configuration and the local Pool protocol. Actual outbound
SSH tunnel setup, route registration at `POST /v1/route` and a live cpaa Lease
remain the ticket 10 cutover proof against the real Gateway relay. Every
container, server process, temporary probe Dockerfile, temporary folder and
built production and probe overlay images is removed on exit, including Ctrl-C.

For the ticket 09 shared stack, mount the Docker socket into the server
container, set `TUXPOOL_RUNNER_IMAGE` to the locally built Runner tag, keep the
server reachable at the configured `TUXPOOL_POOL_URL` (host networking or a
published loopback port), supply relay settings and the mode-600 key file
through the gitignored env file or a mount, and document
`TUXPOOL_RUNNER_SECURITY_OPT=apparmor=unconfined` only for hosts whose AppArmor
profile blocks `ip netns add`.
