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
import { deriveSlotRows, slotRowModel } from "./slot-table-model.ts";
import type { SlotRowModel } from "./slot-table-model.ts";
import { rowTestIdPlugin } from "./table-plugins.ts";

interface SlotTableProps {
  /** Runtime slots from the snapshot; config-only slots are added below. */
  slots: SlotView[];
  /** The configured inventory, so a fresh pool is not an empty screen. */
  configSlots: string[];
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

const plugins: Record<string, TablePlugin<SlotRowModel>> = {
  rowTestId: rowTestIdPlugin<SlotRowModel>((row) => `slot-row-${row.slot}`),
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
      <Text data-testid={`desired-${row.slot}`}>{row.desired}</Text>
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
          desired: row.desired,
          connected: row.connected,
        })}
        stop={stopAction({
          desired: row.desired,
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
  configSlots,
  repo,
  now,
  defaults,
  commands,
  isFeedDown,
  onOpenConfig,
}: SlotTableProps) {
  const visible = deriveSlotRows(configSlots, slots, now);
  if (visible.length === 0) {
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

  const rows = visible.map(slot => slotRowModel(slot, now, repo));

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
        plugins={plugins}
      />
    </VStack>
  );
}
