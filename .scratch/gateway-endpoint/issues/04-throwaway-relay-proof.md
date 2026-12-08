# 04: Throwaway relay live proof

**What to build:** The outstanding live proof runs on a throwaway Gateway relay: one real Slot from a GitHub runner opens its reverse tunnel to the relay's loopback, the harness runs on that same host, and one request through the Lease returns the Exit's address. The evidence names the Slot, the published port, the Exit and the returned address. Killing the Exit moves the next request to a fresh Lease with a different Exit address. A run that cannot be performed is recorded as "could not run" and the ticket stays open.

**Blocked by:** 02, 03

**Status:** ready-for-human

- [ ] One request from the relay host through a Lease returns the Exit's address, not the relay host's or the runner's.
- [ ] The evidence names the Slot, the published port, the Exit and the returned address.
- [ ] After the Exit is killed, the next request uses a fresh Lease and returns a different Exit address.
- [ ] The relay host's firewall still exposes only SSH publicly after the run.
- [ ] The run records bytes in and out if the relay has counters; otherwise it records "not measured".
- [ ] A run that cannot be performed is recorded as "could not run", with the missing prerequisite, and the ticket stays open.

## Notes

Spec: Order of work step 1. This supersedes the outstanding Slot Gateway live proof. It uses the current v1 Lease (username `lease`) and no Router, so it proves the transport without committing to colocation. The published port is loopback on the relay host, so the harness must run there. The old proof's evidence format is still the target: Slot, port, Exit, returned address, then a second Exit after the first is killed.
