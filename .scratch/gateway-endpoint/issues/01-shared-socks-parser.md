# 01: Share the SOCKS5 handshake parser

**What to build:** One pure SOCKS5 frame parser serves both the Slot's Gateway listener and the future Gateway relay Router, so greeting and username/password parsing cannot drift. The parser reads a buffer incrementally and returns a greeting, an auth pair, a CONNECT request or a malformed result, without owning a socket, a timer or a logger. The existing Gateway listener keeps its behaviour and its tests.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The Gateway listener uses the shared parser and its existing SOCKS tests pass unchanged.
- [ ] A buffer split at every byte boundary yields the same greeting and auth result.
- [ ] A wrong version, an unsupported method, a truncated length and an oversized field are reported as malformed and are never read past the available bytes.
- [ ] The CONNECT parser keeps its current behaviour for IPv4, IPv6, a host name and a truncated address.
- [ ] The parser has no socket, timer, logging or environment dependency.

## Notes

Spec: Testing Decisions, Gateway and Router. This is a prefactor and lands green before the Router. Extract frame parsing only; the Router's routing state machine and the Gateway's dial choice stay where they are. If the Router turns out to need a different frame shape, fold this ticket into 05 rather than forcing a shared abstraction.
