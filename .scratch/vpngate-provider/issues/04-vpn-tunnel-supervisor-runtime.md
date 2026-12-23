# 04: VPN tunnel supervisor runtime

**What to build:** Each Slot owns a tunnel supervisor that opens one OpenVPN tunnel per VPN Gate node in its own Linux network namespace, runs a local microsocks SOCKS5 proxy inside that namespace, and publishes only a loopback host-side SOCKS5 endpoint to the runner and Gateway. A tunnel is ready only when its local SOCKS endpoint accepts connections and carries a request through the node. The supervisor opens one tunnel per node, enforces the effective per-slot tunnel cap with one tunnel reserved for VPN Gate egress and at most cap minus one concurrent US exit tunnels, installs OpenVPN and microsocks on demand on ubuntu-latest, skips VPN Gate gracefully when installation, passwordless sudo or the tun device is unavailable, and removes child processes, temporary configs and network namespaces on exit, signal, timeout or cycle end.

**Blocked by:** 02 (Configurable auto-spawn, total slot ceiling, and tunnel cap)

**Status:** ready-for-agent

**Checks:** `npm test`

- [ ] A configured node starts OpenVPN and microsocks through the injected child-process seam and becomes ready only after the fake SOCKS5 endpoint accepts and carries a request through the node.
- [ ] A second request for the same node does not open a second tunnel, and requests beyond the effective cap, after reserving the egress tunnel, are refused with a named reason.
- [ ] Missing binaries trigger an install attempt; unavailable install, sudo or tun returns a named skip outcome without failing the cycle, while tunnel readiness failures remain observable.
- [ ] Exit, signal, timeout and cycle-end paths stop OpenVPN and microsocks, delete each created namespace, and remove temporary config files.
