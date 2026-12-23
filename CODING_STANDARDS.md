# Coding standards

Reviewer-facing judgment calls for tuxpool. Mechanical rules (typecheck, knip, `check:issues`,
linting of unused code) are enforced by tooling and are not repeated here.

## Reuse canonical shared primitives

Do not copy a parallel implementation of a primitive that already exists. Extend or fix the
canonical one instead:

- Protocol identity, exit source, protocol validation and proxy-key helpers:
  `packages/protocol/src/index.ts` (`exitProxyKey`, `exitIdentity`, `parseExitIdentity`,
  `p2pProxyKeyFromExitIdentity`, `isValidProxyHost`, `EXIT_SOURCES`).
- Echo and HTTP probe parsing: `src/tuxler/echo.ts`.
- Proxy memory records and candidate assembly: `src/edge/proxy-memory.ts` (`parseProxyKey`,
  `readStoredProxyRecords`, `proxyCandidatesForSweep`, `proxyCandidatesForExitFill`, and the
  related verdict/lifetime helpers).
- Web exit source tag and display model: `web/src/ExitSourceTag.tsx` and
  `web/src/exit-source-model.ts`.
- The canonical exit source list is `EXIT_SOURCES` in the protocol package; do not hardcode a
  second list in the server, worker or web code.

If the canonical primitive almost fits, change it in place and migrate its callers rather than
forking a local variant. Additive wire fields must tolerate legacy or stored data defaults:
readers accept a missing field and supply a safe default instead of rejecting old records.

## Keep domain docs truthful

Persisted state or domain vocabulary changes must update `docs/state-map.md` and
`GLOSSARY.md` in the same change. This is a judgment call, not an automated check: the state
map claims to cover every piece of state and the glossary defines the shared terms, so a stale
entry misleads the next reviewer and implementer. See `docs/agents/domain.md`.

## Web workspace rules

For any change under `web/`, the Astryx rules in `web/AGENTS.md` take precedence over general
styling instincts. Read that file before touching the web workspace.

## Scope of this file

Keep this file short and pointer-heavy. Add a rule here only when it records a reviewer
judgment that tooling cannot enforce; leave mechanical checks to their scripts and docs.
