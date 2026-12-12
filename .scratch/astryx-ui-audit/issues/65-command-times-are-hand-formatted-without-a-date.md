# 65: Command times are hand-formatted `HH:MM:SS` with no date, so a log spanning days cannot be ordered

**What to build:** Each command row shows when it was issued, including the date, so a log spanning days can be read in order.

**Blocked by:** 63

**Status:** ready-for-agent

Severity: medium
Screen: Commands
Source finding: Commands-F3; commands.md Rendered evidence N9
Pass: second

## Acceptance criteria

- [ ] With entries from two different days, each row shows the date and the order is readable. Proven by a browser render of the Commands Destination with a two-day fixture; `[data-testid="command-row"]` must still resolve.
- [ ] The updated time assertion passes. Proven by `npm run e2e:browser`.

## Problem

`formatCommandTime` builds `HH:MM:SS` by hand from local `getHours`/`getMinutes`/`getSeconds`
(`web/src/command-log-model.ts:77-84`). The model carries only that string, not the instant
(`web/src/command-log-model.ts:16-17`, set at `:53`), and the entry renders it as plain `Text`
(`web/src/CommandTimeline.tsx:94-96` and `:169-174`). `Timestamp` is not imported in any of the four
Commands files.

N9 confirms the format in the render: `app-commands-1440.png` and `app-commands-390.png` show
24-hour `HH:MM:SS` with tabular numbers and no date and no zone, 18:14:53 → 18:21:17 across the
seven readable entries. All captured entries are from one day, so the render cannot show the failure
this causes; the source argument stands on its own: the Command log is "the chronological record of
commands" (`GLOSSARY.md:188-189`) and holds up to 50 entries (`src/edge/pool-object.ts:192`, applied
at `:933`), which on a quiet pool spans days. With time-of-day only, entries from different days are
indistinguishable and the record cannot be read in order.

## Reference

- `astryx component Timestamp --dense` (`web/node_modules/@astryxdesign/core/dist/Timestamp/Timestamp.d.ts`)
  `value` (unix seconds or ISO), `format` including `'date_time'` ("Mar 21, 2025, 2:51 PM"),
  `'time'`, `'system_date_time'` ("2025-03-21 14:51:53") and `'system_time'` ("14:51:53"),
  `isTimezoneShown`, `timezoneID`, and a copyable hover card by default.
- App precedent: `web/src/SlotTable.tsx:587-590` already renders `<Timestamp … format="date_time" />`.
- Shipped precedent: `pages/incident-console/page.tsx:486` (`format="time"`).
- Spec decision 20 names `Timestamp` as part of the row rebuild.

## Fix

1. Carry the instant on the model: add `issuedAt: number` to `CommandRowModel`
   (`web/src/command-log-model.ts:14-31`) and set `issuedAt: command.issuedAt` in `commandRowModel`
   (`:50-63`).
2. Render it through `Timestamp` in the row's `endContent` (issue 63's composition), keeping the
   non-finite guard that `formatCommandTime` has today (`web/src/command-log-model.ts:78`), a bad
   timestamp must stay the `, ` dash rather than become whatever `Timestamp` renders for `NaN`:

   ```tsx
   {Number.isFinite(row.issuedAt) ? (
     <Timestamp
       value={Math.floor(row.issuedAt / 1000)}
       format="date_time"
       color="secondary"
     />
   ) : (
     <Text type="supporting" color="secondary">—</Text>
   )}
   ```

   `format="date_time"` is chosen to match the app's existing `Timestamp` usage
   (`web/src/SlotTable.tsx:587-590`). Keep `formatCommandTime` only if something else still needs
   the bare string; delete it and the `timeLabel` field if not.
3. **Update the scenario in the same change.** `scripts/cockpit-scenario.mts:1583` requires
   `/\d{2}:\d{2}:\d{2}/` to match each row's text; `format="date_time"` renders "Mar 21, 2025, 2:51
   PM", so that regex fails. Replace it with an assertion on the `<time>` element's ISO `datetime`
   attribute inside the row (for example `row.querySelector("time")?.getAttribute("datetime")`),
   which is a stronger check than a text regex and survives a format change.

   The alternative, if the operator wants the 24-hour seconds text kept: `format="system_date_time"`
   renders "2025-03-21 14:51:53", adds the date, and leaves `:1583` passing, but it is a
   machine-readable format, not the one the rest of the app uses.

## Behaviour change

Yes. Before: `18:14:53`. After: e.g. `Mar 21, 2025, 6:14 PM`, rows gain a date, and the visible
time format changes from a fixed 24-hour clock to the locale `date_time` format.

## Verify

- Render the Commands destination at 1440×900 and 390×844 with entries from **two different days**
  (the scenario's fixtures are all one day, so this needs a fixture change or a manual render) and
  confirm the date is on the row and the order is readable.
- Run `npm run e2e:browser` and confirm the updated time assertion passes.

## Not verified

- A multi-day log was never rendered, N9's entries are all from one day.
- `isTimezoneShown` / `timezoneID` were not decided; the fix above leaves the viewer's own zone and
  no zone abbreviation, as today.
- The choice between `date_time` and `system_date_time` was made by this audit for app consistency,
  not confirmed with the operator.
- Locale and RTL behaviour were not inspected (`commands.md`, "Not inspected").
