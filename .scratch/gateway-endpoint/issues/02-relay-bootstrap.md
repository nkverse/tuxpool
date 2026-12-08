# 02: Gateway relay bootstrap and runbook

**What to build:** A fresh Linux host becomes a Gateway relay from a checked-in bootstrap template and runbook: a dedicated tunnel account, key-only SSH, no root or password login, no agent or X11 forwarding, reverse forwards bound to loopback only, one permitted local forward to the relay's loopback admin address, a private-network SOCKS bind by default, a firewall that exposes only SSH publicly, and the directories and mode-600 environment file the Router will use. Tailscale is the recommended private network, the public bind is a documented opt-in, and the runbook covers rebuild and key rotation.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] A fresh host following the runbook reaches a clean `sshd -t`, with password, root, agent and X11 logins refused.
- [x] An SSH session can open a reverse forward on loopback, and a reverse forward on a non-loopback address is refused.
- [x] The tunnel account can open the admin local forward and no other local forward.
- [x] The firewall exposes the SSH port publicly and the SOCKS port only on the private interface. A public SOCKS bind is refused unless the public mode is explicitly enabled.
- [x] The Router working directory and a mode-600 environment file exist, and the runbook states that the Router unit arrives with 05.
- [x] Node 22 and the repository's run command are installed or documented on the host.
- [x] The runbook covers rebuild, Tailscale join, SSH key rotation, route token rotation and rollback.
- [x] The bootstrap template embeds no secret.

## Notes

Spec: D6, D10. The Router itself arrives in 05. Do not put a placeholder binary or a fake systemd unit on the host: a unit that starts nothing hides a failure. The SSH port must be reachable from GitHub-hosted runners. The admin listener is loopback only and is reached through the local forward from 06, never through a public port. The runbook states that the free tier is enough for the proof and not for traffic, and that the kept relay is a separate sizing decision.

## Comments

- Branch: `ticket/gp-02`.

Built `deploy/gateway-relay/cloud-init.yaml` (no secret) and
`deploy/gateway-relay/runbook.md`, guarded by `src/relay-bootstrap.test.ts`.
The template creates the dedicated `tunnel` account, key-only sshd with
loopback-only reverse forwards and one admin local forward, the default-deny
firewall with SSH public and SOCKS only on `tailscale0`, the Router working
directory `/srv/tuxpool/relay`, the mode-600 `/etc/tuxpool/relay.env`, Node 22,
and the Tailscale package. It starts no Router unit, because that unit arrives
with 05.

Local evidence:

- `npm run check:issues`: passes (gateway-endpoint 17 tickets, slot-gateway 8).
- `npm test`: 727 tests pass on this commit, and 736 pass after merging
  `feat/gateway-endpoint` at `0e794886`; 0 fail either time.
- `npm run lint`: passes (exit 0).
- PyYAML parses the template: two `write_files` entries and 23 `runcmd` entries.
- The extracted sshd drop-in passes `sshd -t`. `sshd -T -C user=tunnel` reports
  `permitrootlogin no`, `passwordauthentication no`,
  `kbdinteractiveauthentication no`, `authenticationmethods publickey`,
  `x11forwarding no`, `allowagentforwarding no`, `permittunnel no`,
  `gatewayports no`, `permitlisten 127.0.0.1:* localhost:*`,
  `permitopen 127.0.0.1:8787`, `permittty no` and `maxsessions 0`.
- A local sshd with those exact directives was driven with a real client.
  `-R 127.0.0.1:0:127.0.0.1:9000` allocated a port and carried an HTTP request.
  `-R 0:127.0.0.1:9000`, the current v1 tunnel's form, also allocated, which is
  why `localhost:*` is permitted alongside `127.0.0.1:*`. `-R 0.0.0.0:0` and
  `-R *:0` were refused. A local forward to `127.0.0.1:8787` opened and reached
  a listener. A local forward to `127.0.0.1:9000` failed with
  `administratively prohibited`. Password-only auth was refused, root login was
  refused, a session was refused under `MaxSessions 0`, `-A` left
  `SSH_AUTH_SOCK` empty, and `-X` failed with an X11 refusal.

Pending the host, so unticked: the fresh-host `sshd -t`, the real `tunnel`
account's forward matrix, the firewall check from outside (`nmap`, `ss -lntp`),
the on-host directories and environment file, and Node 22 on the host. The
Router's listen sockets and the public-bind refusal additionally wait on 05.
The runbook sections 2, 4, 6, 7 and 8 are the host procedure.

The local probes used the current user with the same sshd directives, because a
subagent cannot create the `tunnel` user. That proves the config, not the
account creation.

Commit: the branch head on `ticket/gp-02` (see `git log -1`).

Host run, 2026-12-08:

- Project `tuxpool-proof-3d2352`, zone `us-central1-a`, `e2-micro`, Ubuntu 24.04, 30 GB standard disk, reserved external IP `34.172.47.47`, Tailscale `100.107.164.17`.
- `cloud-init status --long`: done, no errors. `sshd -T` reports `permitrootlogin no`, `passwordauthentication no`, `kbdinteractiveauthentication no`, `authenticationmethods publickey`, `x11forwarding no`, `allowagentforwarding no`, `permittunnel no`, `gatewayports no`, `permitlisten 127.0.0.1:* localhost:*`, `permitopen 127.0.0.1:8787`.
- `ufw` allows `22/tcp` from anywhere and `1080/tcp` only on `tailscale0`; the GCP firewall allows only `tcp:22`. A `tunnel` reverse forward and a `-L 127.0.0.1:<local>:127.0.0.1:8787` both opened, and `GET /v1/routes` through the forward returned `{"routes":[]}`.
- `tunnel` and `relay` exist; `/etc/tuxpool/relay.env` is `0600 root:root`; `/srv/tuxpool/relay` is `root:relay 0750`. Node `v22.23.5`, Tailscale `1.102.3`, joined as `tuxpool-relay`.
- The Router started on `100.107.164.17:1080` and `127.0.0.1:8787`; a blank `RELAY_BIND_HOST` failed closed; `POST /v1/route` with `RELAY_TOKEN` registered a route and `/metrics` returned the counters.
- The free-tier `e2-micro` has 1 GB RAM and 2 GB swap. That is enough for the proof; the kept relay is sized separately.

