import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Link } from "@astryxdesign/core/Link";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Table, pixel, proportional } from "@astryxdesign/core/Table";
import type { TableColumn, TablePlugin } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";

import type {
  CommandRecord,
  PoolDefaults,
  SlotView,
} from "./protocol.ts";
import { SlotControls } from "./SlotControls.tsx";
import { drainAction, startAction, stopAction } from "./slot-controls-model.ts";
import { slotRowModel } from "./slot-table-model.ts";
import type { SlotRowModel } from "./slot-table-model.ts";

interface SlotTableProps {
  slots: SlotView[];
  /** `owner/repo` from the snapshot; empty when the workflow is unconfigured. */
  repo: string;
  /** Snapshot time, so every age is relative to the same instant. */
  now: number;
  /** Start-popover prefill, straight from the snapshot config. */
  defaults: PoolDefaults;
  /** Authoritative command log from the snapshot. */
  commands: CommandRecord[];
  /** A reconnecting feed must not disable control actions. */
  isFeedDown: boolean;
  onOpenConfig: () => void;
}

/**
 * The table has no row click, so the run link is the keyboard path into a
 * row. The row itself still carries a stable test id for the browser scenario.
 */
const rowTestId: TablePlugin<SlotRowModel> = {
  transformBodyRow: (props, item) => ({
    ...props,
    htmlProps: {
      ...props.htmlProps,
      "data-testid": `slot-row-${item.slot}`,
    },
  }),
};

const columns = (
  defaults: PoolDefaults,
  commands: CommandRecord[],
): TableColumn<SlotRowModel>[] => [
  {
    key: "slot",
    header: "Slot",
    width: pixel(96),
    renderCell: row => (
      <Text weight="semibold" hasTabularNumbers>
        {row.slot}
      </Text>
    ),
  },
  {
    key: "phase",
    header: "Phase",
    width: proportional(1, { minWidth: 190 }),
    renderCell: row => (
      <VStack gap={0.5}>
        <HStack gap={1.5} vAlign="center">
          <StatusDot variant={row.phaseTone} label={row.phaseDescription} />
          <Text>{row.phaseLabel}</Text>
        </HStack>
        {!row.connected && (
          <Text type="supporting" color="secondary">
            not connected
          </Text>
        )}
      </VStack>
    ),
  },
  {
    key: "desired",
    header: "Desired",
    width: pixel(88),
    renderCell: row => (
      <Text data-testid={`desired-${row.slot}`}>{row.desiredLabel}</Text>
    ),
  },
  {
    key: "bucket",
    header: "Bucket",
    width: pixel(132),
    renderCell: row => (
      <Text hasTabularNumbers color="secondary">
        {row.bucketLabel}
      </Text>
    ),
  },
  {
    key: "country",
    header: "Country",
    width: pixel(84),
    renderCell: row => <Text>{row.countryLabel}</Text>,
  },
  {
    key: "spent",
    header: "Spent",
    width: pixel(76),
    align: "end",
    renderCell: row => (
      <Text hasTabularNumbers>
        {row.spentLabel}
      </Text>
    ),
  },
  {
    key: "allowance",
    header: "Allowance",
    width: pixel(104),
    align: "end",
    renderCell: row => (
      <Text hasTabularNumbers>
        {row.allowanceLabel}
      </Text>
    ),
  },
  {
    key: "age",
    header: "Age",
    width: pixel(80),
    align: "end",
    renderCell: row => (
      <Text hasTabularNumbers color="secondary">
        {row.ageLabel}
      </Text>
    ),
  },
  {
    key: "run",
    header: "Run",
    width: pixel(120),
    renderCell: row =>
      row.runHref === null ? (
        <Text color="secondary">—</Text>
      ) : (
        <Link
          href={row.runHref}
          isExternalLink
          label={`Open run ${row.runLabel} on GitHub`}>
          {row.runLabel}
        </Link>
      ),
  },
  {
    key: "actions",
    header: "Actions",
    width: pixel(300),
    renderCell: row => (
      <SlotControls
        slot={row.slot}
        start={startAction({
          desired: row.desiredLabel,
          connected: row.connected,
        })}
        stop={stopAction({
          desired: row.desiredLabel,
          connected: row.connected,
        })}
        drain={drainAction({ connected: row.connected, phase: row.phase })}
        defaults={defaults}
        commands={commands}
      />
    ),
  },
];

/** Dense slot inventory: what each slot is doing, asked for and spending. */
export function SlotTable({
  slots,
  repo,
  now,
  defaults,
  commands,
  isFeedDown,
  onOpenConfig,
}: SlotTableProps) {
  if (slots.length === 0) {
    return (
      <EmptyState
        title="No slots yet"
        description="Add a slot in the Config view so the supervisor knows what to fill."
        actions={
          <Button
            label="Open Config"
            variant="secondary"
            onClick={onOpenConfig}
            data-testid="open-config-empty"
          />
        }
      />
    );
  }

  const rows = slots.map(slot => slotRowModel(slot, now, repo));

  return (
    <VStack gap={2}>
      {isFeedDown && (
        <Text
          type="supporting"
          color="secondary"
          data-testid="commands-lag-note">
          The live feed is down. Commands still send over HTTP, but results may
          lag until the feed reconnects.
        </Text>
      )}
      <Table
        aria-label="Slots"
        data={rows}
        columns={columns(defaults, commands)}
        idKey="slot"
        density="compact"
        dividers="rows"
        textOverflow="truncate"
        plugins={{ rowTestId }}
      />
    </VStack>
  );
}
