# 05: Pool config with validation and inventory semantics

**What to build:** One pool config document holds the slot inventory and the start defaults. It is validated, stored in the pool, exposed in the snapshot, and it defines what adding or removing a slot means.

**Blocked by:** 02 (Durable desired intent).

Status: resolved

- [ ] A pool with no config reports the defaults: slots `slot-0` to `slot-9`, country `US`, roots 10, branch 5, hold 60 minutes, max cycles 50.
- [ ] A read returns the config. A replace writes the whole document, persists it, broadcasts to UI sockets, and the snapshot exposes it.
- [ ] Config survives prune and a worker or Durable Object redeploy.
- [ ] Slot names must match `slot-[a-z0-9-]{1,24}`, at most 50 slots, roots 1-20, branch 1-10, hold 1-180, max cycles 1-500. An invalid value is rejected with a specific message and leaves the stored config unchanged.
- [ ] Adding a slot appends it, sets desired `running`, and does not dispatch a workflow.
- [ ] Removing a slot drops it from config, sets desired `stopped`, delivers a stop when a runner is connected, and leaves the stopped intent record so a supervisor cycle cannot resurrect it.
- [ ] The snapshot exposes the GitHub repository name used for dispatch, so the screen can link a slot to its run.
- [ ] The end-to-end harness covers validation, add, remove, prune survival and the snapshot shape.
- [ ] `npm test` and `npm run typecheck` pass, and all GitHub checks are green on the pushed branch.

## Comments

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/05-pool-config-inventory` @ `63d22b88`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47117758077 (green); integration merge `e3218eb3` on `feat/cockpit-v1`.

One `PoolConfig` document (defaults `slot-0`…`slot-9`, US/10/5/60/50) with validated `GET/PUT /v1/config`; add sets running intent without dispatch, remove sets stopped intent and stops only a connected runner; config survives prune and a worker restart; snapshot exposes `config` and `repo`. 9 config unit tests and 40 harness checks.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
