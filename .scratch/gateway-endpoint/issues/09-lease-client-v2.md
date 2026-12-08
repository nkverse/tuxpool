# 09: Lease client v2: expiry, session, probe

**What to build:** The consumer client honours `expiresAt`. It stops opening connections at the expiry minus a 30 second skew, sends one release, and reports a local `expired` loss if the Pool has not already ended the Lease. It exposes a session handle with the proxy URL, a probe and release. The probe opens the Lease as a SOCKS5 client, requests a configurable echo endpoint, and passes only when the echoed address equals the Lease's Exit address. It surfaces `gateway-changed` and `demand-reduced`, ignores an unknown reason, and can lower its demand through a second `demand` message.

**Blocked by:** 08

**Status:** ready-for-agent

- [ ] A fake socket and clock prove that no new connection is opened after the skew, that exactly one release is sent, and that a local `expired` event is delivered once.
- [ ] A Lease lost by the Pool before the skew does not also produce a local `expired`.
- [ ] The session exposes the proxy URL, a probe and an idempotent release; release after a loss is harmless.
- [ ] The probe passes when the fake Gateway echoes the Lease's Exit address and fails on a wrong username, a refused CONNECT, a timeout or a different address.
- [ ] `gateway-changed` and `demand-reduced` are delivered unchanged; an unknown reason string is delivered or ignored without throwing.
- [ ] A lower demand sends a second `demand` message and does not mark existing Leases done.
- [ ] Closing the client clears every expiry timer and releases nothing twice.
- [ ] The published client is self-contained; the cpaa vendored copy is replaced in 10 and the equality test passes there.

## Notes

Spec: D5, D11, user stories 20 to 30. The session's probe is the same check the live-proof harness performs; switch the harness to it and keep its evidence format. The echo default is `http://ipwho.is/`; parse the `ip` field and compare it with the Lease's `exitIp`. The skew is configurable but 30 seconds by default. Unknown reasons must be tolerated because a Pool deploy can precede a consumer deploy. The client's expiry timer is local; the Gateway still enforces the token's expiry in 11.
