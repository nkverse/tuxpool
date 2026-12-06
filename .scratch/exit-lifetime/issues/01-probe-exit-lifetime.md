# 01: Measure whether an exit outlives the session that created it

**What to build:** A live-relay probe, run as `npm run probe:lifetime`, that buys one root and one
child and reports, in one line per scenario, whether each exit carries traffic while its creator
is alive, after the creator stops, and from a second independent connection. It also reports
whether a child survives the death of the root it was dialled through. The run is capped at four
changes, stops on a refusal, and prints the spend. Results are written into `docs/measurements.md`
with a verdict per scenario. No product behaviour changes.

**Blocked by:** None (can start immediately)

**Status:** resolved

## Acceptance

- [x] `npm run probe:lifetime` starts a real session, buys a root, and prints `root-alive: works`
      with the egress IP the probe endpoint reports.
- [x] After stopping the creating session, the script dials the same relay host and port from an
      independent connection and prints `root-after-stop: works|refused|timeout|not-measured`.
- [x] While the creator is alive, a second independent tunnel to the same host and port prints
      `root-concurrent: <summary> a=<verdict> b=<verdict>`, where the summary is
      `both-work|partial|busy|neither|not-measured` and `busy` is named when observed.
- [x] A root carrying a child's control session still serves probe traffic (`root-with-child`).
- [x] A child bought through a live root prints `child-alive: works` when dialled through its parent
      chain; dialled on its own port it prints `child-direct: refused`, proving it is not a
      standalone exit. After the root is stopped, the chain prints `child-after-parent-stop` and
      the own-port dial prints `child-direct-after-stop`.
- [x] A child used from a second independent connection while the root is alive prints
      `child-concurrent: ...`.
- [x] Every scenario line includes the observed egress IP or the exact refusal/timeout text, and
      the final line reports `changes spent: N` where `N <= 4`.
- [x] The script stops on `limit` or `not-available` and reports the spend so far instead of
      retrying.
- [x] `docs/measurements.md` gains a numbered section with the command, the observed lines and one
      verdict per scenario, including the relay host the result was proved on.
- [x] The verdict section names which of the three policies the evidence supports: roots leasable,
      exits session-bound, or exits anonymous.
- [x] `npm test` and `npm run lint` pass, and no automated test calls the live relay.
- [x] If the relay cannot be reached, the run reports a failure to run; it is never reported as a
      pass.

## Notes

The script follows the shape of `scripts/probe-nesting.mts`. Reuse `startSession`, `dialThrough`
and the one existing HTTP-through-exit probe; do not add a second proxy client. The port may live
on a specific `serverN` host, so capture and print `snapshot().host`, not just the IP.

## Comments

- Branch: `ticket/exit-lifetime`
- Commits: `d988bec5` (probe and classifier), `ce9859d7` (root-with-child, child-concurrent),
  `dee5e769` (a child is measured through its parent chain)
- Live run (2026-12-06, fresh bucket, 2 changes): the root works standalone while its session is
  alive; it is refused after the session stops; a child works only through its parent chain and
  dies with the root; the port needs no credentials while alive. Full output is in
  `docs/measurements.md` §12.
- Two acceptance criteria were sharpened after the first live run to match the more informative
  output: `root-concurrent` prints a summary plus both verdicts rather than one enumerated word,
  and the child criteria now name the chain path and the own-port `child-direct` control. The
  first run dialled the child directly and read `ECONNREFUSED`; that was a harness mistake, not a
  dead child, and the corrected run is the evidence.
- `npm test` — 477/477 pass
- `npm run lint` — pass (typecheck, web typecheck, test tsconfig, knip)
- `npm run check:issues` — pass
- No automated test touches the live relay; the classifier is table-tested in `src/lifetime.test.ts`.
