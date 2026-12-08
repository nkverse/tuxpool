# 02: Gateway relay bootstrap and runbook

**What to build:** A fresh Linux host becomes a Gateway relay from a checked-in bootstrap template and runbook: a dedicated tunnel account, key-only SSH, no root or password login, no agent or X11 forwarding, reverse forwards bound to loopback only, one permitted local forward to the relay's loopback admin address, a private-network SOCKS bind by default, a firewall that exposes only SSH publicly, and the directories and mode-600 environment file the Router will use. Tailscale is the recommended private network, the public bind is a documented opt-in, and the runbook covers rebuild and key rotation.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A fresh host following the runbook reaches a clean `sshd -t`, with password, root, agent and X11 logins refused.
- [ ] An SSH session can open a reverse forward on loopback, and a reverse forward on a non-loopback address is refused.
- [ ] The tunnel account can open the admin local forward and no other local forward.
- [ ] The firewall exposes the SSH port publicly and the SOCKS port only on the private interface. A public SOCKS bind is refused unless the public mode is explicitly enabled.
- [ ] The Router working directory and a mode-600 environment file exist, and the runbook states that the Router unit arrives with 05.
- [ ] Node 22 and the repository's run command are installed or documented on the host.
- [ ] The runbook covers rebuild, Tailscale join, SSH key rotation, route token rotation and rollback.
- [ ] The bootstrap template embeds no secret.

## Notes

Spec: D6, D10. The Router itself arrives in 05. Do not put a placeholder binary or a fake systemd unit on the host: a unit that starts nothing hides a failure. The SSH port must be reachable from GitHub-hosted runners. The admin listener is loopback only and is reached through the local forward from 06, never through a public port. The runbook states that the free tier is enough for the proof and not for traffic, and that the kept relay is a separate sizing decision.
