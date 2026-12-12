# 63: Command log entries are muted cards on a hand-built rail instead of `List` + `ListItem` rows

**What to build:** The command log reads as a list of rows: each command is one row carrying its dot, time, issuer, status and result, and more rows fit the screen.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: high
Screen: Commands
Source finding: Commands-F1; commands.md Rendered evidence N1, N2, N3, N5, N6
Pass: second

## Acceptance criteria

- [ ] At 1440x900 and 390x844 the log renders as a semantic list of rows with no marker chip and no rail, and more than seven rows fit the 900px frame. Proven by a browser render of the Commands Destination; `[data-testid="command-row"]` must still resolve.
- [ ] `[data-testid="command-row"]`, `[data-testid="command-status"]` and `[data-testid="command-result"]` still resolve, and the rail assertion is gone rather than failing. Proven by `npm run e2e:browser`.
- [ ] No command row overflows sideways at 390x844. Proven by the scenario's sideways-scroll assertion in `npm run e2e:browser`.

## Problem

Every command is wrapped in its own `Card` (`web/src/CommandTimeline.tsx:143`), fronted by a second
fixed-size `Card` used as a marker (`web/src/CommandTimeline.tsx:46`), and joined to the next entry by
a vertical `Divider` (`web/src/CommandTimeline.tsx:51-59`). The comment at
`web/src/CommandTimeline.tsx:24-31` attributes the composition to "the timeline template style".

The render is the evidence for why the pattern goes:

- N1, each entry card measures 1055×68 (x 368→1423, y 97→164) at 1440 and 306px wide at 390, at a
  112px entry pitch (`app-commands-1440.png`, `app-commands-390.png`).
- N6, seven complete entries plus the top edge of the eighth fill the 900px frame (8th card top
  y=881), where `table-page-1440.png` shows 16 rows at a 35px pitch in the same frame. This is the
  single most visible difference on the screen.
- N2, the "one unbroken rail" the comment describes is seven disconnected 1px hairlines in
  `#3C3C3C` on a `#262626` surface (22 luminance steps), drawn only in the gaps (72px each) and
  stopping 2px short of the marker they lead to.
- N3, the marker card and the entry card carry the **same** `#1B1B1B` fill on the `#262626`
  surface, so the marker reads as a detached chip beside the entry rather than as an anchor on a
  rail.
- N5, the meta row (time, issuer, status) sits **outside** the card, below it, so the entry's own
  metadata is a separate visual group from the entry it describes.

**The template attribution is unsupported**, which is why the pattern goes rather than gets
restyled. Checked against the installed 0.7.17 assets in
`web/node_modules/@astryxdesign/cli/assets/templates`: no shipped template renders a fixed-size
`Card` as a timeline marker; none puts a `StatusDot` inside a `Card` marker (the two
`StatusDot`-in-`Card` hits are a KPI tile at `pages/dashboard-alert-rail/page.tsx:852-862` and a
form group at `pages/form-wizard-vertical/page.tsx:1197-1208`); and none uses a vertical `Divider`
as a rail between entries, all nine `Divider orientation="vertical"` hits are breadcrumb, toolbar
or step separators sized by an `xstyle` height (`pages/work-item-detail/page.tsx:395,399`,
`pages/kanban-board/page.tsx:791-795`, `pages/canvas-editor/page.tsx:2071,2380,2435`,
`pages/form-wizard-vertical/page.tsx:650`, `pages/form-wizard-inline/page.tsx:552,652`), and the
other three `orientation="vertical"` hits are `MetadataList` props
(`pages/table-page/page.tsx:897`, `pages/form-wizard/page.tsx:772`,
`pages/form-wizard-inline/page.tsx:878`).

## Reference

- Spec decision 20, "Command log entries are rebuilt as rows (`List` + `ListItem` + `Timestamp`,
  the `incident-console` pattern), replacing the card marker and the divider rail."
- `web/AGENTS.md:23`, "Dense data = rows (Table, List/Item), not Card-wrapped lists."
- `astryx docs principles`, rule 3, dense data renders as rows; anti-pattern "Wrapping every list
  item or page section in a Card".
- `astryx docs layout/structure`, "Card or rows", "records render as rows, Table for columnar and
  List for single-line"; anti-pattern "Card soup: each record wrapped in its own Card".
- `astryx component Card --dense`, "Ask: 'could I reorder or remove this independently?' If no,
  don't use a card." A command entry cannot be reordered or removed independently.
- The shipped list that does the same job:
  `web/node_modules/@astryxdesign/cli/assets/templates/pages/incident-console/page.tsx:477-491`,
  `List density="compact"` (`:479`) wrapping
  `ListItem label description endContent={<Timestamp value={event.at} format="time" color="secondary" />}`
  (`:481-488`, `Timestamp` at `:486`).
- 0.7.17 contracts: `List` (`web/node_modules/@astryxdesign/core/dist/List/List.d.ts`) takes
  `density` (`compact | balanced | spacious`), `hasDividers` and `edge`; `ListItem`
  (`List/ListItem.d.ts`) takes `itemKey`, `label`, `description`, `startContent`, `endContent` and
  extends `BaseProps<HTMLLIElement>`, so `data-testid` reaches the `<li>`.

## Fix

In `web/src/CommandTimeline.tsx`, replace the two near-identical branches (`:80-188`) with one
composition:

```tsx
<List hasDividers density="compact">
  {rows.map(row => (
    <ListItem
      key={row.id}
      itemKey={row.id}
      data-testid={hasTestIds ? "command-row" : undefined}
      startContent={
        <StatusDot variant={row.statusTone} label={row.statusDescription} />
      }
      label={
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Text weight="semibold">{row.actionLabel}</Text>
          {hasSlot ? <Text color="secondary">{row.slotLabel}</Text> : null}
        </HStack>
      }
      description={
        <Text type="supporting" color={row.hasResult ? undefined : "secondary"}>
          {row.resultLabel}
        </Text>
      }
      endContent={
        <HStack gap={3} vAlign="center" wrap="wrap">
          {/* issue 65 replaces this Text with <Timestamp … /> */}
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {row.timeLabel}
          </Text>
          <Text type="supporting" color="secondary">
            {row.issuerLabel}
          </Text>
          <Text
            type="supporting"
            weight="medium"
            data-testid={hasTestIds ? "command-status" : undefined}>
            {row.statusLabel}
          </Text>
        </HStack>
      }
    />
  ))}
</List>
```

Delete `CommandMarkerColumn` (`web/src/CommandTimeline.tsx:32-62`), the `Card` at `:143` and the
`Divider` rail at `:51-59`, with them the now-unused `Card`, `Center`, `Divider` and `StackItem`
imports (`:1-4`) and the comment at `:24-31` that misattributes them.

Constraints on the rebuild:

- Keep every `data-testid`: `command-row` (now on the `<li>`), `command-status`,
  `command-result`. `command-rail` disappears with the rail.
- Keep issuer, time, status, action, slot and result inside the row's text,
  `scripts/cockpit-scenario.mts:1576-1584` asserts each `command-row`'s `textContent` contains the
  slot, the action, the result, the issuer (`"ui"`) and a time.
- **Update the scenario in the same change.** The rail assertion at
  `scripts/cockpit-scenario.mts:1614-1621` counts `[data-testid="command-rail"]` and requires one
  per gap between rows; after this change it has no subject, so delete it or replace it with a check
  on the row dividers. (The time-format assertion at `scripts/cockpit-scenario.mts:1583` is issue
  65's.)
- Do not set `edge="bleed"` expecting a full-bleed divider. `List`'s `edge` docs
  (`List/List.d.ts`) say `outset` and `bleed` reach into the padding of a Card, Section, Dialog or
  BottomSheet and that "the automatic padding of LayoutContent and LayoutPanel aren't supported
  yet"; the list sits directly in `<LayoutContent padding={4}>`
  (`web/src/CommandLog.tsx:60`), so the default `padded` (or `flush`) is what will actually render.
- Keep `isCompact` working for the inspector's caller (`web/src/SlotTable.tsx:617`): the folded
  composition must still render the miniature there. What the destination does at the breakpoint is
  issue 64, land this issue first, then that one.

## Behaviour change

Yes. Before: a column of muted cards with a detached marker chip and seven faint hairline segments,
no list semantics, and the meta row outside the card. After: a semantic `<ul>`/`<li>` list with row
dividers; the dot sits beside the label, the time, issuer and status sit inside the row as
`endContent`, and the card background and rail are gone. The 112px entry pitch goes with them.

## Verify

- Re-render the Commands destination at 1440×900 and 390×844 and compare against
  `app-commands-1440.png` and `app-commands-390.png`: more than seven rows should fit the 900px
  frame, the marker chip and the rail should be gone, and the meta row should read as part of its
  row.
- Run `npm run e2e:browser`: `command-row`, `command-status` and `command-result` must still
  resolve, and the rail assertion must be gone rather than failing.
- Confirm nothing overflows at 390, `scripts/cockpit-scenario.mts:1828-1856` asserts that no
  ancestor of a command row scrolls sideways.

## Not verified

- The rebuilt row has never been rendered; every pixel claim above describes the current cards.
- The `acked` and `queued` statuses and a missing-result (`, `) row never appeared in a render, so
  the entry was only seen with `failed` and `delivered` (`commands.md`, "Not captured").
- A 50-entry log was not rendered, and no accessibility-tree or screen-reader pass was run.
- The inspector's compact usage (`web/src/SlotTable.tsx:617`) was read in source only, not
  rendered.
