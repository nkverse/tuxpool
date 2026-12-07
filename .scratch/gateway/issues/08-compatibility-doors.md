# 08: The doors other tools expect

**What to build:** The lease port speaks HTTP CONNECT as well as SOCKS5, so anything that only
understands an HTTP proxy works on the same address. One fixed local port also exists for manual
browsing, where every new connection picks a live exit, so a browser survives exits dying.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] `curl -x http://127.0.0.1:<lease port> https://ifconfig.me` returns the same address the
      lease named, and a TLS site loads through it.
- [ ] A plain-HTTP request through the same port is forwarded with its original path and host,
      not mangled into a tunnel.
- [ ] `curl -x http://127.0.0.1:<fixed port> https://ifconfig.me` returns some live exit's
      address, and a second request after that exit dies returns a different live address
      rather than failing.
- [ ] With no live exits the fixed port refuses the request with an error a person can read,
      instead of hanging.

Checks: `npm test`; `npm run verify:gateway`.
