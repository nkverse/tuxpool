# 85: The save timeout is announced in different words from the ones the banner renders

**What to build:** A save timeout is announced in the same words the banner shows.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Config
Source finding: Config-F6
Pass: second

## Acceptance criteria

- [ ] With a save forced to time out, the announced string equals the title rendered in `[data-testid="config-error"]`. Proven by reading the live region in a browser run of the timeout state.

## Problem

`persist` builds its own timeout sentence, "The pool did not answer the save; try again."
(`web/src/ConfigEditor.tsx:154-157`), and announces it (`web/src/ConfigEditor.tsx:158`). The banner on the same screen
renders `requestErrorText(...)`, whose timed-out branch is `REQUEST_TIMED_OUT_REASON`, "The pool did not answer this
request; it timed out." (`web/src/request-model.ts:14-15`, `:37-43`; rendered at `web/src/ConfigEditor.tsx:285` and
`:348`). The operator hears one sentence and reads another.

## Reference

- `web/src/config-editor-model.ts:5-9` and `web/src/validation-bounds.ts:5-8` both promise the operator one vocabulary.
- `web/src/request-model.ts:37-43` is the wording the rest of the Cockpit uses for a timed-out request.

## Fix

In `persist` (`web/src/ConfigEditor.tsx:154-158`), announce the wording the banner shows:

```ts
const reason =
  outcome.status === "rejected" ? outcome.reason : REQUEST_TIMED_OUT_REASON;
```

Import `REQUEST_TIMED_OUT_REASON` from `./request-model.ts` next to the existing `requestErrorText` import
(`web/src/ConfigEditor.tsx:43`). Reading `requestErrorText(request.state)` after the await also works, but it depends on
the machine state having re-rendered; the outcome carries the same value.

## Behaviour change

Yes, screen-reader text matches the banner in the timeout case. No visual change.

## Verify

- Force a timeout on a save and confirm the announced string equals the banner title.

## Not verified

- No timeout was rendered or spoken; no screen-reader pass.
- The rejected branch already matches: `outcome.reason` (`web/src/use-request.ts:89-93`) and `requestErrorText`'s rejected
  branch (`web/src/request-model.ts:38-40`) both fall back to "The pool refused this action.", so only the timed-out
  branch differs.
