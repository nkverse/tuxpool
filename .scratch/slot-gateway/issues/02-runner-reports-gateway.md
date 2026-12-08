# 02: The runner starts the Gateway and reports it

**What to build:** A Slot starts its Gateway after the first Exits are held and stops it when the Cycle ends. The runner report carries the Gateway address, and the Pool keeps that address on the Slot so the snapshot shows it. A report without a Gateway leaves the address empty and does not fail. A Slot that has stopped reports no Gateway.

**Blocked by:** 01

**Status:** resolved

- [x] A Slot that holds at least one Exit reports a Gateway host and port, and the snapshot shows that address on the Slot.
- [x] The Gateway stops when the Cycle ends, and the Slot then reports no address.
- [x] A report with no Gateway leaves the Slot address empty, and the Pool still accepts the report.
- [x] `npm test` covers the start, report and stop path with the fake relay.

## Comments

Branch `ticket/02-runner-reports-gateway`, commit `963540e3`, merged into
`feat/slot-gateway` by fast-forward.

- `src/runner.ts` starts one Gateway once the Slot begins holding, keeps the dial map
  live across builders, puts the address on every report, and stops it before the final
  report. A blank `leaseSecret` starts none and reports null.
- `src/tree.ts` builds one dialer per ready held Exit. A child is dialled through
  `dialThrough` on its ancestors, because its relay port answers only from the machine
  that holds the chain.
- `packages/protocol/src/index.ts` adds `GatewayAddress`, `SlotView.gateway`, and an
  optional `RunnerReport.gateway`. `src/edge/pool-object.ts` stores it, accepts a report
  without it, and reads an older stored view as null.
- `scripts/runner.mts` passes the Pool token as the lease key, so the worker can sign
  and the Gateway can verify with the same secret.
- `src/runner-gateway.test.ts` covers the hold, the stop, the blank secret, and a lease
  token for a child Exit dialled through its ancestors. `src/tuxler/gateway.test.ts`
  covers the live dial map. `src/edge/pool-object.test.ts` covers the report and the
  stored-view migration.
- The lifecycle cases live in their own file because `src/runner.test.ts` already runs
  close to the per-file 60 s timeout.

Checks: `npm test` 650 pass, `npm run lint` clean.
