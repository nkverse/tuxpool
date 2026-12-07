# 04: Record the first live rotation in the measurements document

**What to build:** Evidence that a real Slot rotates. One live Slot runs on a throwaway egress IP with
its own Bucket driven to zero and its pool held below the rotation threshold. The Cycle ends early
with `budget-exhausted` and `recycle: true`, the workflow re-dispatches the slot, the next Cycle lands
on a different egress IP, and that IP reads a fresh Bucket. The run is recorded in the measurements
document as the next numbered section, with the verbatim log lines, the two egress IPs and both
Bucket readings, in the same shape as the recorded supply-refill run. Any contradiction between the
run and the spec is written down there and in the spec's Further Notes rather than smoothed over.

**Blocked by:** 01, 02, 03

**Status:** ready-for-agent

- [ ] A live Slot on a throwaway egress IP, with its own Bucket at zero Allowance and its pool below the threshold, ends its Cycle early with `budget-exhausted` and `recycle: true`.
- [ ] The worked log shows the rotation line, the workflow re-dispatching the slot, the next Cycle's egress IP differing from the rotated one, and a fresh Bucket reading on the new IP.
- [ ] The run also shows the 30-second probe cadence in effect, so death detection and rotation are both evidenced by the same run.
- [ ] `docs/measurements.md` records the run as the next numbered section with the verbatim lines, the egress IPs and the Bucket readings.
- [ ] Any behaviour that contradicts the spec is recorded in the measurements section and in the spec's Further Notes.
- [ ] `npm run lint` and `npm run check:issues` pass.
