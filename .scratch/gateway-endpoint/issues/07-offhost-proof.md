# 07: Off-host live proof through the stable endpoint

**What to build:** The Router and the new tunnel run on the Gateway relay, one real Slot publishes through it, and the harness runs on the operator's laptop, outside the relay, through the stable address. The request returns the Exit's address, not the laptop's or the runner's. Killing the Exit moves the next request to a fresh Lease with a different Exit address. The run records bytes in and out from the relay counters and turns them into a rough per-Slot bandwidth figure.

**Blocked by:** 02, 03, 05, 06

**Status:** ready-for-human

- [ ] The harness runs on the laptop and reaches the Exit through the relay's stable address with no port forward, no local receiver and no bridge.
- [ ] The echo returns the Exit's address and neither the laptop's nor the runner's address.
- [ ] After the Exit is killed, the next request uses a fresh Lease and returns a different Exit address.
- [ ] Two Leases from one Slot are dialable at the same time through the one stable address.
- [ ] A short repeated transfer through the Lease records bytes in and out and a rough per-Slot rate.
- [ ] The relay's public firewall still exposes only SSH, and the stable address is reachable only on the private network unless public mode was enabled.
- [ ] A run that cannot be performed is recorded as "could not run", with the missing prerequisite, and the ticket stays open.

## Notes

Spec: Order of work step 2; user stories 1 to 5, 12, 13. This proof still uses the v1 Lease (username `lease`), so it proves the stable endpoint before the credential change. The laptop must join the private network for the default bind. The measured rate is an input to the relay sizing decision, not a production guarantee; the production-sizing run is 17.
