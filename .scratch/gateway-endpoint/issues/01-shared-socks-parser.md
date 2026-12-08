# 01: Share the SOCKS5 handshake parser

**What to build:** One pure SOCKS5 frame parser serves both the Slot's Gateway listener and the future Gateway relay Router, so greeting and username/password parsing cannot drift. The parser reads a buffer incrementally and returns a greeting, an auth pair, a CONNECT request or a malformed result, without owning a socket, a timer or a logger. The existing Gateway listener keeps its behaviour and its tests.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] The Gateway listener uses the shared parser and its existing SOCKS tests pass unchanged.
- [x] A buffer split at every byte boundary yields the same greeting and auth result.
- [x] A wrong version, an unsupported method, a truncated length and an oversized field are reported as malformed and are never read past the available bytes.
- [x] The CONNECT parser keeps its current behaviour for IPv4, IPv6, a host name and a truncated address.
- [x] The parser has no socket, timer, logging or environment dependency.

## Notes

Spec: Testing Decisions, Gateway and Router. This is a prefactor and lands green before the Router. Extract frame parsing only; the Router's routing state machine and the Gateway's dial choice stay where they are. If the Router turns out to need a different frame shape, fold this ticket into 05 rather than forcing a shared abstraction.

## Comments

- Branch: `ticket/gp-01`
- Commit: `33ee8f497927762b6837cdaf4b617c65ddd99e72`
- Modules: `src/tuxler/socks-frames.ts` holds the parser; `src/tuxler/socks.ts` now imports it and re-exports `SocksTarget` for existing callers.
- Split buffers: `src/tuxler/socks-frames.test.ts` feeds the greeting and auth frame at every byte boundary and asserts the same completed frame.
- Malformed input: wrong version, no acceptable method, a length that cannot be satisfied (`atEnd`), and a declared field above `maxFieldBytes` are each asserted as `malformed`; every prefix of a valid frame is asserted incomplete, then malformed at end, without reading past the buffer.
- CONNECT: IPv4, IPv6, lowercased host name, trailing tunnel bytes and truncation keep the listener's previous results.
- Dependency check: the test reads the parser source and asserts no imports, no `process`, no timers and no `console`.
- `npm test`: pass, 726 tests.
- `npm run lint`: pass.
- `npm run check:issues`: pass (`gateway-endpoint: 17 tickets`, `slot-gateway: 8 tickets`).
