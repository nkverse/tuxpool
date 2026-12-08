# 03: Live-proof harness

**What to build:** One command leases an Exit from the Pool, dials it as a SOCKS5 proxy with the Lease's username and password, requests an echo endpoint, and prints the Lease id, Slot, Exit address, gateway address and the address the echo returned, then releases the Lease. It never prints or passes the token on a command line, and it distinguishes "no supply" from "the probe failed".

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Against a local fake Pool feed and a fake SOCKS Gateway, the command prints one evidence line with the Lease id, Slot, Exit, gateway and observed address.
- [x] The token appears in no stdout, stderr, process argument or world-readable file.
- [x] A wrong username, a wrong password and a refused CONNECT each exit non-zero with a distinct message.
- [x] An empty Pool exits with a distinct "no supply" result and does not hang.
- [x] The command releases the Lease on success, on a failed probe and on SIGINT.
- [x] The evidence line is stable enough for the live-proof tickets to paste into a comment.

## Notes

Spec: user stories 13, 28, 29. This harness is used by 04 and 07 and is superseded by the client session in 09; keep its output format. The default echo is `http://ipwho.is/` and is configurable. The consumer token comes from the environment. Use a mode-600 temporary config for any tool that would otherwise put the token in argv. Do not log the token on a failure.

## Comments

- Branch: `ticket/gp-03`
- Commits: `ca54bae1` (harness, test and command), `f9f74055` (end the echo read at Content-Length or the zero chunk)
- Command: `npm run live:proof` (`scripts/live-proof.mts`)
- Evidence line: `live-proof lease=<id> slot=<slot> exit=<ip> gateway=<host>:<port> observed=<ip> echo=<url>`
- Checks:
  - `npm test`: 734 pass, 0 fail (includes the 8 new `scripts/live-proof.test.ts` cases)
  - `npm run lint`: pass (preflight, typecheck, web typecheck, test typecheck, knip)
  - `npm run check:issues`: pass (gateway-endpoint: 17 tickets)
- Notes: the proof passes only when the echo names the Lease's Exit address, per D11, so a wrong address is reported as `probe-failed` after the evidence line and the Lease is still released. The token is read from `TUXPOOL_POOL_TOKEN` in the environment only; the command performs no file I/O and never logs the password. `scripts/**/*.test.ts` was added to the test glob and to `tsconfig.test.json` so the test can live next to the script.
