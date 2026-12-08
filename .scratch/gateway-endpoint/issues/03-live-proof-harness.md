# 03: Live-proof harness

**What to build:** One command leases an Exit from the Pool, dials it as a SOCKS5 proxy with the Lease's username and password, requests an echo endpoint, and prints the Lease id, Slot, Exit address, gateway address and the address the echo returned, then releases the Lease. It never prints or passes the token on a command line, and it distinguishes "no supply" from "the probe failed".

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Against a local fake Pool feed and a fake SOCKS Gateway, the command prints one evidence line with the Lease id, Slot, Exit, gateway and observed address.
- [ ] The token appears in no stdout, stderr, process argument or world-readable file.
- [ ] A wrong username, a wrong password and a refused CONNECT each exit non-zero with a distinct message.
- [ ] An empty Pool exits with a distinct "no supply" result and does not hang.
- [ ] The command releases the Lease on success, on a failed probe and on SIGINT.
- [ ] The evidence line is stable enough for the live-proof tickets to paste into a comment.

## Notes

Spec: user stories 13, 28, 29. This harness is used by 04 and 07 and is superseded by the client session in 09; keep its output format. The default echo is `http://ipwho.is/` and is configurable. The consumer token comes from the environment. Use a mode-600 temporary config for any tool that would otherwise put the token in argv. Do not log the token on a failure.
