# 35: The row-activation plugin omits `rowModel: "flat"`, so the table is admitted as a `custom` row model

**What to build:** The slot table keeps its rows addressable by test id and admits windowing, with no visible change to the table.

**Blocked by:** 22

**Status:** ready-for-agent

Severity: low
Screen: Slots
Source finding: Slots-F10
Pass: first

## Acceptance criteria

- [ ] The table renders identically and the rows keep their test ids: `[data-testid="slot-row-slot-0"]` and `[data-testid="slot-row-slot-1"]` still resolve, and the row still opens `[data-testid="slot-detail"]`. Proven by `npm run e2e:browser`.
- [ ] `npm run lint` and `npm test` pass. Proven by `npm run lint` and `npm test`.

## Problem

The `rowActivation` plugin at `web/src/SlotTable.tsx:285-321` declares no
`rowModel`, while `rowTestIdPlugin` declares `rowModel: "flat"` at
`web/src/table-plugins.ts:15`, where it has no effect, because
`Table/tableIdentity.ts:77-88` picks the first plugin whose
`rowModel !== 'flat'` and which has a body transform.

Consequences: `Table/BaseTable.tsx:715-717` refuses windowing ("structural body
modifiers must declare rowModel: 'flat' to admit windowing") and
`Table/BaseTable.tsx:386` marks each row context `kind: 'unknown'` instead of
`'product'`.

## Reference

- `Table/types.ts:511-516`: "Declare `'flat'` when they keep one product row per
  data item. A body transform without a declaration makes the table's row model
  `custom`".
- The sibling declares it (`web/src/ExitTable.tsx:565`). The shipped
  `table-filter` template does not, the same doc/template split recorded in
  issue 24.

## Fix

Add `rowModel: "flat"` to the `rowActivation` plugin object at
`web/src/SlotTable.tsx:285-321` and keep it on `rowTestIdPlugin`
(`web/src/table-plugins.ts:15`).

## Behaviour change

No, no virtualization is configured today. It re-enables windowing and makes
the row context `kind: 'product'`.

## Verify

- The table renders identically; rows keep their `data-testid` and the
  row-activation handlers (issue 22's `xstyle` must still be returned).
- `npm run lint` and `npm test` pass.

## Not verified

- Whether any Astryx consumer reads the row context's `kind` on this screen,
  not inspected.
