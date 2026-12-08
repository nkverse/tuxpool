# 06: The Gateway published through an outbound tunnel

**What to build:** The runner opens an outbound SSH reverse tunnel from the Slot to the operator's relay host. The relay host gets one local port per Slot that forwards to the Slot's Gateway. The runner parses the allocated port and reports the pair as the Lease address, so the Pool issues Leases that the consumer can dial. When the tunnel exits, the Slot reports no Gateway and its Leases are lost with `slot-gone`. No inbound port opens on the runner. Missing or invalid tunnel configuration shows as no supply and does not crash-loop the runner.

**Blocked by:** 02, 03

**Status:** ready-for-agent

- [ ] A Slot with tunnel configuration opens an outbound SSH reverse tunnel on start and reports the published host and port.
- [ ] A Lease carries the published address, and a connection from the relay host reaches the Slot's Gateway through the tunnel.
- [ ] When the tunnel process exits, the Slot reports no Gateway and its Leases are lost with `slot-gone`.
- [ ] No inbound port is opened on the runner.
- [ ] Missing or invalid tunnel configuration leaves the Slot without a Gateway and does not crash-loop it.
- [ ] A reporter test with a fake tunnel process covers port parsing and tunnel death.
