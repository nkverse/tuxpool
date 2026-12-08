# 02: The runner starts the Gateway and reports it

**What to build:** A Slot starts its Gateway after the first Exits are held and stops it when the Cycle ends. The runner report carries the Gateway address, and the Pool keeps that address on the Slot so the snapshot shows it. A report without a Gateway leaves the address empty and does not fail. A Slot that has stopped reports no Gateway.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A Slot that holds at least one Exit reports a Gateway host and port, and the snapshot shows that address on the Slot.
- [ ] The Gateway stops when the Cycle ends, and the Slot then reports no address.
- [ ] A report with no Gateway leaves the Slot address empty, and the Pool still accepts the report.
- [ ] `npm test` covers the start, report and stop path with the fake relay.
