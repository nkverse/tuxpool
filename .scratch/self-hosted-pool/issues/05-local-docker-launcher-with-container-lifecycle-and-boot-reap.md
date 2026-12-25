# 05: Local Docker launcher with container lifecycle and boot reap

**What to build:** The local Docker launcher becomes the default Slot launcher. Through an injected Docker client or Docker socket adapter it creates, labels, inspects and removes one Runner container per Slot, assigns a local run id, passes Slot name, run id and Slot settings, and records the container id in Slot state or attachment. Stop, Slot removal and Pool server boot remove or reap stale Runner containers so no orphan remains after a restart or crash. The Runner still does not resurrect itself; the Pool alarm remains the only thing that replaces a missing Runner. A launcher failure, Docker socket failure or failed container start appears as a named failed Command or Slot state in the Snapshot and Cockpit. The GitHub launcher stays selectable through env or config.

**Blocked by:** 04

**Status:** resolved

## Acceptance criteria

- [x] The local Docker launcher is the default and creates, labels, inspects and removes one Runner container per Slot through the injected Docker client, passing Slot name, local run id and Slot settings and recording the container id.
- [x] Fake Docker client tests prove container create, inspect and remove, expected labels, run id, missing container handling, failed create handling, stop and drain cleanup, Slot removal cleanup and boot-time stale container reap through Slot state and Commands.
- [x] A stopped, removed or orphaned local Runner container is removed on stop, Slot removal and Pool server boot, and the Runner never resurrects itself.
- [x] Docker socket and launcher failures appear as named failed Commands or Slot states in the Snapshot.
- [x] The GitHub launcher remains selectable through env or config.
- [x] Glossary and domain docs name the Slot launcher and distinguish local Docker launch from GitHub Dispatch.
- [x] `npm test`, `npm run lint` and `npm run check:issues` pass.

## Comments

- 2026-12-25: Resolved on branch `self-hosted-pool/05-local-docker-launcher` at commit `1de5093c5c91b8e6be242f9f2d863757e8b05e7a`.
- The runtime-agnostic Docker client and local launcher live in `src/runtime/docker-types.ts`, `src/runtime/docker-launcher.ts`, `src/runtime/docker-client.ts` (Node Unix socket via `node:http`) and `src/runtime/docker-node.ts` (Node wiring helper `createNodeSlotLauncher`). The launcher contract moved to `src/pool/launcher-contract.ts` and is re-exported from `src/pool/launcher.ts`, where local Docker is now the default and `TUXPOOL_SLOT_LAUNCHER=github` keeps the GitHub fallback.
- The local launcher creates one labeled container per Slot with `tuxpool.managed`, `tuxpool.pool`, `tuxpool.server`, `tuxpool.slot` and `tuxpool.run_id` labels, passes `TUXPOOL_SLOT`, `TUXPOOL_RUN_ID`, `GITHUB_RUN_ID` and Slot settings plus CLI arguments, records the container id in `launcherRef`, and sets `RestartPolicy` to `no`.
- Pool core now removes local containers on stop and drain in addition to Slot removal, and runs boot-time stale-container reap through the optional `SlotLauncher.reapStale` hook. Reap and cleanup failures surface as named failed Commands or lost waiting Slots without changing snapshot schema 10.
- Fake Docker client tests in `src/runtime/docker-launcher.test.ts` cover create, inspect, remove, expected labels, run id, Slot settings env, missing containers, failed create and start, unconfigured launcher, stop and drain cleanup, Slot removal cleanup, boot stale reap, boot reap failure and cleanup failure Commands. `src/runtime/docker-client.test.ts` covers the Unix-socket client request shapes and socket failure. Existing GitHub stubbed-fetch tests and worker verification setup explicitly select `TUXPOOL_SLOT_LAUNCHER=github`.
- `npm test`: pass (1382 tests, 0 fail).
- `npm run lint`: pass (typecheck, worker and web typechecks, test typecheck, knip, canonical check).
- `npm run check:issues`: pass.
- Ticket 06 wiring note: call `createNodeSlotLauncher(env, options?)` from `src/runtime/docker-node.ts` at server startup and pass it as `PoolCoreOptions.launcher`; set `TUXPOOL_RUNNER_IMAGE`, `TUXPOOL_SERVER_ID`, `TUXPOOL_POOL_ID`, `DOCKER_SOCKET` or `DOCKER_HOST=unix://...`, and runner env such as `TUXPOOL_POOL_URL` and relay settings. Docker socket access and the Runner image are still owned by ticket 06.
- 2026-12-25: Follow-up fix in commit `350c5a63` on branch `self-hosted-pool/05-local-docker-launcher`. Stop and drain commands to a connected Runner are no longer cancelled on delivery: Pool core stores the deferred launcher cleanup on the Command and runs it only after the Runner acknowledges, the command fails or its deadline elapses, or the Runner socket closes. Cleanup failure still turns the Command into a named failed Command with the launcher error. Stop with no connected Runner still acks and removes its container immediately, operator stop of an auto Slot with a connected Runner defers container removal too, and Slot removal cleanup, boot reap and failed-start handling are unchanged. Fake Docker client tests now prove stop and drain delivery first and container removal only after ack, immediate cleanup for stop with no Runner, removal after Runner disconnect, and named cleanup failure after drain ack; launcher contract tests assert deferred cancel timing. `docs/state-map.md` now describes deferred stop and drain cleanup.
- `npm test`: pass (1384 tests, 0 fail).
- `npm run lint`: pass (typecheck, worker and web typechecks, test typecheck, knip, canonical check).
- `npm run check:issues`: pass.
- 2026-12-25: Code review follow-up on branch `self-hosted-pool/code-review-fixes` at commit `87ff640b5ccdc06bbda71bff0d0688e2c5d9a70e`. Slot-removal launcher cleanup failure now records a named failed stop Command in the Snapshot and command log while removal still completes (`src/pool/core.ts`, `src/pool/launcher.test.ts`, `src/runtime/docker-launcher.test.ts`). Dead `PoolCoreOptions.dockerClient`/`dockerEnv` fields and the `createLocalDockerLauncher` wrapper were removed; launcher construction stays at the host edge. `FakeDockerClient` moved to `src/test/fake-docker-client.ts`, the shared fake runtime is in `src/test/fake-pool-runtime.ts`, and the parity suite moved to `src/pool/core-parity.test.ts` with `PoolCore` and `fakeRuntime`. `docs/state-map.md` now documents the persisted deferred `cleanup` field, its migration default and cleanup failure behavior.
