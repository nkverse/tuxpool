# 06: Container images for the Node server and local Runner

**What to build:** The tuxpool repository owns a Dockerfile for the Node server and a Dockerfile for the local Runner image. The server image runs the Node server with the built Cockpit, binds loopback by default and stores state in a mounted data folder. The Runner image builds on a Linux Node 22 base, includes the existing runner process plus OpenVPN, microsocks, sudo, iptables and iproute2, and receives runner secrets and Slot identity through env values plus an entrypoint-written or mounted relay key file. No credential is baked into the image or written to logs. Runner containers run with only `NET_ADMIN`, `SYS_ADMIN` and `/dev/net/tun`, not full host privilege. Both images build locally from source with no registry or push credentials.

**Blocked by:** 02, 05

**Status:** ready-for-agent

## Acceptance criteria

- [ ] The server image builds locally from its Dockerfile, includes the built Cockpit, runs the Node server on `127.0.0.1:8787` and stores SQLite state under a mounted data folder.
- [ ] The Runner image builds locally on a Linux Node 22 base and contains OpenVPN, microsocks, sudo, iptables, iproute2 and the existing runner process.
- [ ] The Runner container accepts secrets and Slot identity through env values and a mounted or entrypoint-written relay key file, with no credential in the image or logs.
- [ ] The Runner container contract runs with only `NET_ADMIN`, `SYS_ADMIN` and `/dev/net/tun` and does not require full host privilege.
- [ ] Documented local `docker build` commands for both images pass.
