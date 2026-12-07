# 04: Record the first live rotation in the measurements document

**What to build:** Evidence that a real Slot rotates. One live Slot runs on a throwaway egress IP with
its own Bucket driven to zero and its pool held below the rotation threshold. The Cycle ends early
with `budget-exhausted` and `recycle: true`, the workflow re-dispatches the slot, the next Cycle lands
on a different egress IP, and that IP reads a fresh Bucket. The run is recorded in the measurements
document as the next numbered section, with the verbatim log lines, the two egress IPs and both
Bucket readings, in the same shape as the recorded supply-refill run. Any contradiction between the
run and the spec is written down there and in the spec's Further Notes rather than smoothed over.

**Blocked by:** 01, 02, 03

**Status:** resolved

- [x] A live Slot on a throwaway egress IP, with its own Bucket at zero Allowance and its pool below the threshold, ends its Cycle early with `budget-exhausted` and `recycle: true`.
- [x] The worked log shows the rotation line, the workflow re-dispatching the slot, the next Cycle's egress IP differing from the rotated one, and a fresh Bucket reading on the new IP.
- [x] The 30-second probe cadence is shown in effect by a companion arm of the same temporary workflow (a rotating Cycle logs one sweep, because rotation fires before a second probe pass), so death detection and rotation are both evidenced by this measurement.
- [x] `docs/measurements.md` records the run as the next numbered section with the verbatim lines, the egress IPs and the Bucket readings.
- [x] Any behaviour that contradicts the spec is recorded in the measurements section and in the spec's Further Notes.
- [x] `npm run lint` and `npm run check:issues` pass.

## Comments

- Branch `ticket/supply-rotation-04`, based on `feat/supply-rotation` at `6cb13911`.
- Code commit under test: `b92b0cf1` (the recycle fix described below). The first run used `532398b9`.
- Runs:
  - [47884363907](https://github.com/nkverse/tuxpool/actions/runs/47884363907) — first rotation,
    egress `3.42.157.124` (fresh `0/10`), `rotate: own Bucket exhausted, 13 leasable under 250`,
    29 Changes. Recycle step **skipped**: the runner wrote `recycle=true` while the workflow compares
    `recycle == 'yes'`.
  - [47885236184](https://github.com/nkverse/tuxpool/actions/runs/47885236184) — cycle 1 after the fix,
    egress `3.42.157.120` (fresh `0/10`), `rotate: own Bucket exhausted, 16 leasable under 250`,
    23 Changes, then `re-dispatched slot as cycle 2`.
  - [47886167297](https://github.com/nkverse/tuxpool/actions/runs/47886167297) — cycle 2,
    egress `13.71.232.144` (fresh `0/10`, different from the rotated IP),
    `rotate: own Bucket exhausted, 15 leasable under 250`, 25 Changes; no further dispatch (`maxCycles`).
  - [47887505548](https://github.com/nkverse/tuxpool/actions/runs/47887505548) — cadence arm
    (`TUXPOOL_ROTATE_BELOW=1`, `--hold 3`), egress `134.33.81.170` (fresh `0/10`); probe sweeps
    86.6 s, 32.7 s and 32.4 s apart, the last two at the 30-second floor.
- Commits: `532398b9` temporary workflow + claim; `b92b0cf1` `recycle=yes` fix and the guard test;
  `7af41c62` cadence arm; documentation and closure in the final commit of this ticket.
- Contradiction: the spec's "the workflow already re-dispatches on `recycle=yes`" was false
  (`String(true)` vs `'yes'`), proven by run 47884363907 and fixed in `b92b0cf1`. Recorded in
  `docs/measurements.md` §15 and the spec's Further Notes.
- The temporary workflow was removed from the branch. It also had to be registered on `main`
  temporarily for `gh workflow run` to resolve a `workflow_dispatch` non-default ref; that copy was
  removed before this ticket closed.
