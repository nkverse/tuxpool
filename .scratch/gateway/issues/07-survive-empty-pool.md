# 07: A lease request survives an empty pool

**What to build:** Demand is not an error. When the pool is momentarily empty, a lease request
waits for supply instead of failing, and a consumer that would rather not wait can say so and
get an answer immediately. A consumer can also read what the pool currently has, so it can size
its own parallelism.

**Blocked by:** 06

**Status:** ready-for-agent

- [ ] With no live exits, a lease request whose wait is zero returns a refusal that carries a
      retry hint, not a hang and not a lease.
- [ ] With no live exits, a lease request that asks to wait returns a usable lease once an exit
      becomes live, and the time it waited is bounded by what it asked for.
- [ ] A waiting request that times out returns the same refusal shape as the zero-wait case.
- [ ] `GET /v1/pool` reports live exits, active leases, slot count, and whether scale-up is
      paused for supply, and its numbers agree with what lease requests observe.
- [ ] A request that asks for churn receives the newest live exit; the default receives the one
      with the most life remaining.

Checks: `npm test`; `npm run verify:gateway`.
