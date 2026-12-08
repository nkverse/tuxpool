# 09: Lease client v2: expiry, session, probe

**What to build:** The consumer client honours `expiresAt`. It stops opening connections at the expiry minus a 30 second skew, sends one release, and reports a local `expired` loss if the Pool has not already ended the Lease. It exposes a session handle with the proxy URL, a probe and release. The probe opens the Lease as a SOCKS5 client, requests a configurable echo endpoint, and passes only when the echoed address equals the Lease's Exit address. It surfaces `gateway-changed` and `demand-reduced`, ignores an unknown reason, and can lower its demand through a second `demand` message.

**Blocked by:** 08

**Status:** resolved

- [x] A fake socket and clock prove that no new connection is opened after the skew, that exactly one release is sent, and that a local `expired` event is delivered once.
- [x] A Lease lost by the Pool before the skew does not also produce a local `expired`.
- [x] The session exposes the proxy URL, a probe and an idempotent release; release after a loss is harmless.
- [x] The probe passes when the fake Gateway echoes the Lease's Exit address and fails on a wrong username, a refused CONNECT, a timeout or a different address.
- [x] `gateway-changed` and `demand-reduced` are delivered unchanged; an unknown reason string is delivered or ignored without throwing.
- [x] A lower demand sends a second `demand` message and does not mark existing Leases done.
- [x] Closing the client clears every expiry timer and releases nothing twice.
- [x] The published client is self-contained; the cpaa vendored copy is replaced in 10 and the equality test passes there.

## Notes

Spec: D5, D11, user stories 20 to 30. The session's probe is the same check the live-proof harness performs; switch the harness to it and keep its evidence format. The echo default is `http://ipwho.is/`; parse the `ip` field and compare it with the Lease's `exitIp`. The skew is configurable but 30 seconds by default. Unknown reasons must be tolerated because a Pool deploy can precede a consumer deploy. The client's expiry timer is local; the Gateway still enforces the token's expiry in 11.

## Comments

Branch `ticket/gp-09`, implementation commit `1c668f8251ac0c45f52b61d6f448e11248c56167`.

- `npm test`: 793 tests, 793 pass, 0 fail, 0 cancelled.
- `npm run lint`: exit 0 (root typecheck, worker typecheck, web typecheck, test typecheck, knip).
- `npm run check:issues`: gateway-endpoint 17 tickets, slot-gateway 8 tickets.

Evidence lives in `packages/lease-client/src/index.test.ts` (fake socket, fake clock and fake dial prove the skew, one release and one local `expired`), `packages/lease-client/src/probe.test.ts` (fake SOCKS5 Gateway and loopback echo cover pass, wrong username, wrong password, refused CONNECT, timeout, mismatch and interruption) and `scripts/live-proof.test.ts`, which now drives the session probe and keeps the evidence line and exit codes. `tsconfig.worker.json` excludes `packages/lease-client/**` because the consumer package uses `node:net` and must not compile against worker types; the root typecheck still covers it with Node types. A full-suite rerun was needed because `src/tunnel.test.ts` and `src/runner.test.ts` are load-sensitive flakes that also fail on baseline `5833ceb8`; the final run is green.

Session API for ticket 10: `next()` resolves `{ kind: "lease", lease, session }`; `session.proxyUrl`, `session.probe({ endpoint?, timeoutMs?, signal? })`, `session.release()`. `client.setDemand(parallel, country?)` sends a second `demand` message. The client options gain `expirySkewMs` (default 30000), `clock` and `probeDial`.

After merging `feat/gateway-endpoint` at `81d1ef8d` (ticket 11 changes, no conflicts): `npm test` 798 tests, 798 pass, 0 fail; `npm run lint` exit 0; `npm run check:issues` exit 0.

