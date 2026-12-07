# 13: A consumer API document

**What to build:** One document the operator's other application can be written against: how to
ask for a lease, what the response means, what to do when a lease is lost or expires, how many
parallel leases are reasonable, and worked examples for a browser automation tool and for curl.
Every example in it runs.

**Blocked by:** 08

**Status:** ready-for-agent

- [ ] The document covers the lease lifecycle end to end, including the rule that a lost lease
      is never re-pointed and the consumer must ask for a new one.
- [ ] It states how a consumer learns an exit's replacement time and what to do with it.
- [ ] It shows a browser automation example and a curl example, both of which execute against
      the local check environment without edits.
- [ ] It states that consumers never hold the pool credential, and what the Gateway exposes
      instead.

Checks: each example executed against `npm run verify:gateway`; `npm run check:issues`.
