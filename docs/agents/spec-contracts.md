# Spec contracts before implementation

Read this before implementing a spec that has tickets under `.scratch/<feature>/issues/`.
A green build is not acceptance; the contract is what stops the implementation from
drifting into a different product.

## Checklist

- [ ] **Shared names and shapes are fixed first.** One vocabulary for slots, exits,
      commands, sessions and config lives in the spec (and `GLOSSARY.md` where it
      matters). Types in `src/pool/protocol.ts` match those names. If the tickets use a
      different word for the same thing, resolve it in the spec before coding.
- [ ] **Contradictions are listed for the operator.** Collect every place a ticket
      conflicts with the spec or with another ticket (scope, field names, statuses,
      acceptance steps) and put the list in the spec or the issue. Do not silently pick
      a side; the operator decides before the wave starts.
- [ ] **Action enablement is written down per action.** For each control (start, stop,
      drain, rotate, config write), say when it is enabled, what it needs from the
      snapshot, and why it is disabled. The UI and the API must agree.
- [ ] **Empty states are specified.** For each table and view, write what shows when
      there are no slots, no exits, no config, no commands, or a slot is still building.
      "Blank" is not an empty state.
- [ ] **Evidence ownership is explicit.** Mark each acceptance step agent-run (script,
      test, browser scenario) or operator-run (real slot, real deploy, real rotate).
      Agent-run evidence must be reproducible by a command; operator-run evidence must
      name the command and what to record.
- [ ] **Session and revocation semantics are stated.** Say how a session is created,
      how long it lasts, and what revokes it. For HMAC tickets, `DELETE` clears the
      browser cookie only; token rotation is the global revocation. Do not write
      acceptance that assumes a replayed cookie is revoked.
- [ ] **Deployment and acceptance assumptions are stated.** Name the deploy command,
      the post-deploy check, the worker version/URL, the repo variables and secrets,
      and which parts of acceptance wait on GitHub Actions (schedules can lag; manual
      dispatch is the repeatable path).

## Sequencing

1. Resolve names, shapes and contradictions with the operator.
2. Write the enablement and empty-state rules into the spec.
3. Split tickets so each has one observable outcome and one owner (agent or operator).
4. Implement; after deploy run the committed checks (`npm run prod:check`) before
   calling acceptance started.
5. Record the evidence where the ticket says, and leave operator-run steps for the
   operator.
