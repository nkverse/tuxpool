import type { HTMLAttributes } from "react";

import { EmptyState } from "@astryxdesign/core/EmptyState";
import { HStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Table, pixel, proportional } from "@astryxdesign/core/Table";
import type { TableColumn, TablePlugin } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";

import { commandRowModels } from "./command-log-model.ts";
import type { CommandRowModel } from "./command-log-model.ts";
import type { PoolSnapshot } from "./protocol.ts";

const columns: TableColumn<CommandRowModel>[] = [
  {
    key: "time",
    header: "Time",
    width: pixel(96),
    renderCell: row => (
      <Text hasTabularNumbers color="secondary">
        {row.timeLabel}
      </Text>
    ),
  },
  {
    key: "action",
    header: "Action",
    width: pixel(88),
    renderCell: row => <Text weight="medium">{row.actionLabel}</Text>,
  },
  {
    key: "slot",
    header: "Slot",
    width: pixel(104),
    renderCell: row => (
      <Text hasTabularNumbers color={row.slotLabel === "—" ? "secondary" : undefined}>
        {row.slotLabel}
      </Text>
    ),
  },
  {
    key: "issuer",
    header: "Issuer",
    width: pixel(88),
    renderCell: row => <Text color="secondary">{row.issuerLabel}</Text>,
  },
  {
    key: "status",
    header: "Status",
    width: proportional(1, { minWidth: 170 }),
    renderCell: row => (
      <HStack gap={1.5} vAlign="center">
        <StatusDot variant={row.statusTone} label={row.statusDescription} />
        <Text weight="medium" data-testid="command-status">
          {row.statusLabel}
        </Text>
      </HStack>
    ),
  },
  {
    key: "result",
    header: "Result",
    width: proportional(2, { minWidth: 260 }),
    renderCell: row => (
      <Text color={row.hasResult ? undefined : "secondary"} data-testid="command-result">
        {row.resultLabel}
      </Text>
    ),
  },
];

/**
 * Rows are log entries, not controls: this only adds the stable `data-testid`
 * the browser scenario uses to count and read them.
 */
const rowTestId: TablePlugin<CommandRowModel> = {
  rowModel: "flat",
  transformBodyRow: props => ({
    ...props,
    htmlProps: {
      ...props.htmlProps,
      ...({
        "data-testid": "command-row",
      } as HTMLAttributes<HTMLTableRowElement>),
    },
  }),
};

const plugins: Record<string, TablePlugin<CommandRowModel>> = { rowTestId };

export interface CommandLogProps {
  /** The current live snapshot; every socket message replaces it. */
  snapshot: PoolSnapshot;
}

/**
 * The command log the operator reconstructs their actions from. It renders the
 * snapshot's bounded list exactly as ordered (newest last) and never polls or
 * invents a row; a status is always the server's own word plus a dot, so the
 * four states differ without colour alone.
 */
export function CommandLog({ snapshot }: CommandLogProps) {
  if (snapshot.commands.length === 0) {
    return (
      <EmptyState
        isCompact
        title="No commands yet"
        description="Issued commands appear here with their delivery status and the runner's result. Use the Start, Stop, Drain or Rotate actions on a slot."
        data-testid="commands-empty"
      />
    );
  }

  return (
    <Table
      aria-label="Commands"
      data={commandRowModels(snapshot.commands)}
      columns={columns}
      idKey="id"
      density="compact"
      dividers="rows"
      textOverflow="truncate"
      plugins={plugins}
    />
  );
}

export default CommandLog;
