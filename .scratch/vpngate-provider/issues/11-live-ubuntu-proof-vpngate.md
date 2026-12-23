# 11: Live ubuntu-latest proof of VPN Gate tunnel, egress, US exit, and cleanup

**What to build:** A dispatched `live-slot.yml` run on a real ubuntu-latest runner proves a real OpenVPN tunnel and local microsocks SOCKS5 endpoint to a VPN Gate node, Tuxler login egress through a non-US node with a fresh bucket, echo and US consumer-ASN proof for a US VPN Gate exit when a US node is online, and complete cleanup after the run with no leaked OpenVPN or microsocks processes, namespaces or temporary configs. If no US node is online at run time, the US exit leg is recorded as could not run, never as a pass, while the tunnel and egress legs still prove. Secrets and environment handling in the workflow remain preserved. Evidence is recorded in `docs/measurements.md` as the next numbered section, and this ticket's comment points to that section.

**Blocked by:** 05 (VPN Gate egress selection and fixed-cycle egress), 06 (VPN Gate US exits: qualify, register, dial, and lease)

**Status:** ready-for-agent

**Checks:** named live `live-slot.yml` evidence run; `npm run check:issues`, `npm run lint`, `npm test`

- [ ] The live run proves a real OpenVPN tunnel with a working local SOCKS5 endpoint on ubuntu-latest and records the run link and verbatim evidence.
- [ ] Tuxler login egress through a non-US VPN Gate node succeeds with a fresh bucket and zero Changes spent by the login probe.
- [ ] When a US node is online, the US exit leg records echo and US consumer-ASN proof; when none is online, the run records that the leg could not run rather than a pass.
- [ ] Post-run evidence shows no leaked OpenVPN or microsocks processes, namespaces or temporary configs.
- [ ] The evidence section is recorded in `docs/measurements.md` and the named checks pass.
