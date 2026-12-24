import { useMemo, useRef, useState } from "react";
import type { HTMLAttributes } from "react";

import { BottomSheet } from "@astryxdesign/core/BottomSheet";
import { Button } from "@astryxdesign/core/Button";
import {
  CheckboxList,
  CheckboxListItem,
} from "@astryxdesign/core/CheckboxList";
import { Divider } from "@astryxdesign/core/Divider";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading, Text } from "@astryxdesign/core/Text";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { InfoTip } from "@astryxdesign/core/InfoTip";
import {
  Layout,
  LayoutContent,
  LayoutHeader,
  LayoutPanel,
} from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import {
  MetadataList,
  MetadataListItem,
} from "@astryxdesign/core/MetadataList";
import { Popover } from "@astryxdesign/core/Popover";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { ResizeHandle, useResizable } from "@astryxdesign/core/Resizable";
import { Section } from "@astryxdesign/core/Section";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import {
  Table,
  proportional,
  useTableColumnSettings,
  useTableColumnSettingsState,
  useTableSortable,
  useTableSortableState,
} from "@astryxdesign/core/Table";
import type {
  ColumnSettingsOption,
  TableColumn,
  TablePlugin,
  TableSortComparator,
} from "@astryxdesign/core/Table";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Timestamp } from "@astryxdesign/core/Timestamp";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import {
  ChevronDownIcon,
  MagnifyingGlassIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";

import {
  exitIdentity,
  type CommandRecord,
  type ExitRecord,
  type PoolDefaults,
  type SlotView,
} from "@tuxpool/protocol";
import { SlotControls } from "./SlotControls.tsx";
import { exitsHeldBySlot } from "./exit-source-model.ts";
import { ExitSourceTag } from "./ExitSourceTag.tsx";
import {
  ALLOWANCE_HELP,
  ALLOWANCE_LABEL,
  deriveSlotRows,
  slotRowModel,
} from "./slot-table-model.ts";
import type { SlotRowModel } from "./slot-table-model.ts";
import { COMPACT_SURFACE_QUERY, DENSITY_OPTIONS, densityFrom } from "./table-view.ts";
import type { Density } from "./table-view.ts";
import { rowTestIdPlugin } from "./table-plugins.ts";
import { tableRowStyles } from "./table-row-styles.ts";
import type { PoolTotals } from "./totals.ts";

interface SlotTableProps {
  /** Runtime slots from the snapshot; config-only slots are added below. */
  slots: SlotView[];
  /** Snapshot Exits, so the Slot Inspector can show the Exits it holds. */
  exits: ExitRecord[];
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
  /** The seven pool-wide metrics summarised in the page header. */
  totals: PoolTotals;
  onOpenConfig: () => void;
  /** Rotate is exit-scoped, so this hands a slot focus to Exits. */
  onOpenExits: (slot: string) => void;
}

type SlotColumnKey =
  | "slot"
  | "runtime"
  | "desired"
  | "bucket"
  | "country"
  | "spent"
  | "allowance"
  | "supply"
  | "age"
  | "run";

const DEFAULT_COLUMNS: SlotColumnKey[] = [
  "slot",
  "runtime",
  "desired",
  "bucket",
  "allowance",
];

/**
 * The table template hides secondary columns on a compact surface rather than
 * letting the row scroll sideways. These are the columns an operator still
 * needs to identify and act on a slot from a phone.
 */
const COMPACT_COLUMNS: ReadonlySet<SlotColumnKey> = new Set([
  "slot",
  "runtime",
  "desired",
]);

const COLUMN_OPTIONS: ReadonlyArray<ColumnSettingsOption<SlotColumnKey>> = [
  { key: "slot", label: "Slot", isAlwaysVisible: true },
  { key: "runtime", label: "Runtime" },
  { key: "desired", label: "Desired" },
  { key: "bucket", label: "Bucket" },
  { key: "country", label: "Country" },
  { key: "spent", label: "Spent" },
  { key: "allowance", label: ALLOWANCE_LABEL },
  { key: "supply", label: "Supply" },
  { key: "age", label: "Age" },
  { key: "run", label: "Run" },
];

const POOL_METRICS = [
  { label: "Exits", key: "exits", testId: "totals-exits" },
  { label: "Unique IPs", key: "uniqueIps", testId: "totals-unique-ips" },
  { label: "Leasable", key: "leasable", testId: "totals-leasable" },
  {
    label: "Connected slots",
    key: "connectedSlots",
    testId: "totals-connected-slots",
  },
  {
    label: "Changes spent",
    key: "changesSpent",
    testId: "totals-changes-spent",
  },
  {
    label: "Allowance left",
    key: "allowanceLeft",
    testId: "totals-allowance-left",
  },
  {
    label: "Duplicates removed",
    key: "duplicatesRemoved",
    testId: "totals-duplicates-removed",
  },
] as const;

// Row cursor/highlight come from the shared table-row styles; this table
// registers no sticky-columns plugin to read a row overlay variable.

/**
 * Pool totals as one wrapping summary line in the page header. The table
 * template has no stat tiles, and a line wraps whole metrics instead of
 * breaking labels mid-word on a phone.
 */
function PoolSummary({
  totals,
  hasActiveFilter,
}: {
  totals: PoolTotals;
  hasActiveFilter: boolean;
}) {
  return (
    <VStack gap={1} data-testid="pool-summary">
      <HStack gap={3} vAlign="center" wrap="wrap">
        {hasActiveFilter ? (
          <HStack gap={1.5} vAlign="center">
            <Text color="secondary">Pool-wide totals:</Text>
          </HStack>
        ) : null}
        {POOL_METRICS.map(metric => {
          const value = totals[metric.key];
          return (
            <HStack key={metric.key} gap={1.5} vAlign="center">
              <Text color="secondary">{metric.label}</Text>
              <Text
                weight="semibold"
                hasTabularNumbers={typeof value === "number"}
                data-testid={metric.testId}>
                {value === null ? "unmetered" : String(value)}
              </Text>
            </HStack>
          );
        })}
      </HStack>
      <HStack gap={3} vAlign="center" wrap="wrap" data-testid="pool-source-summary">
        {totals.sourceLifetimes.map(row => (
          <HStack
            key={row.source}
            gap={1.5}
            vAlign="center"
            data-testid={`totals-source-${row.source}`}>
            <Text color="secondary">{row.label}</Text>
            <Text
              weight="semibold"
              hasTabularNumbers
              data-testid={`totals-source-${row.source}-live`}>
              {`live ${row.live}`}
            </Text>
            <Text color="secondary">
              {`avg lifetime ${row.averageLabel}`}
            </Text>
            <Text color="secondary">
              {`${row.lifetimeSamples} samples`}
            </Text>
          </HStack>
        ))}
      </HStack>
    </VStack>
  );
}

/** Dense slot inventory: what each slot is doing, asked for and spending. */
export function SlotTable({
  slots,
  exits,
  configSlots,
  repo,
  now,
  defaults,
  commands,
  totals,
  onOpenConfig,
  onOpenExits,
}: SlotTableProps) {
  const isCompactSurface = useMediaQuery(COMPACT_SURFACE_QUERY);
  const detailWidth = useResizable({
    defaultSize: 380,
    minSize: 320,
    maxSize: 560,
  });

  const [query, setQuery] = useState("");
  const [runtimeFilter, setRuntimeFilter] = useState<string | null>(null);
  const [density, setDensity] = useState<Density>("balanced");
  const [activeSlot, setActiveSlot] = useState<string | null>(null);
  const [activeColumns, setActiveColumns] =
    useState<SlotColumnKey[]>(DEFAULT_COLUMNS);
  const lastRowRef = useRef<HTMLTableRowElement | null>(null);

  const visible = useMemo(
    () => deriveSlotRows(configSlots, slots, now),
    [configSlots, slots, now],
  );
  const rows = useMemo(
    () => visible.map(slot => slotRowModel(slot, now, repo)),
    [visible, now, repo],
  );

  const runtimeOptions = useMemo(() => {
    const labels = new Set<string>();
    for (const row of rows) labels.add(row.runtimeLabel);
    return [...labels].sort((a, b) => a.localeCompare(b));
  }, [rows]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter(row => {
      if (runtimeFilter !== null && row.runtimeLabel !== runtimeFilter) return false;
      if (needle === "") return true;
      return (
        row.slot.toLowerCase().includes(needle) ||
        row.bucketLabel.toLowerCase().includes(needle) ||
        row.countryLabel.toLowerCase().includes(needle) ||
        row.supplyReasonLabel.toLowerCase().includes(needle) ||
        (row.spawnDecisionLabel ?? "").toLowerCase().includes(needle) ||
        (row.autoSpawnDecisionLabel ?? "").toLowerCase().includes(needle) ||
        row.gatewayLabel.toLowerCase().includes(needle)
      );
    });
  }, [rows, query, runtimeFilter]);

  const hasActiveFilter = query.trim() !== "" || runtimeFilter !== null;

  function clearAll() {
    setQuery("");
    setRuntimeFilter(null);
  }

  const comparators = useMemo<
    Partial<Record<SlotColumnKey, TableSortComparator<SlotRowModel>>>
  >(
    () => ({
      spent: (a, b) => a.spentValue - b.spentValue,
      allowance: (a, b) => a.allowanceRankValue - b.allowanceRankValue,
    }),
    [],
  );

  const { sortedData, sortConfig } = useTableSortableState<
    SlotRowModel,
    SlotColumnKey
  >({
    data: filtered,
    defaultSort: [{ sortKey: "slot", direction: "ascending" }],
    comparators,
  });
  const sortPlugin = useTableSortable<SlotRowModel, SlotColumnKey>(sortConfig);

  const columnState = useTableColumnSettingsState<SlotColumnKey>({
    columns: COLUMN_OPTIONS,
    activeColumnKeys: activeColumns,
    onChangeActiveColumnKeys: keys => setActiveColumns([...keys]),
    defaultColumnKeys: DEFAULT_COLUMNS,
  });
  const columnPlugin = useTableColumnSettings<SlotRowModel, SlotColumnKey>(
    columnState.columnSettingsConfig,
  );

  function openInspector(slot: string) {
    setActiveSlot(slot);
  }

  const rowTestId = useMemo(
    () => rowTestIdPlugin<SlotRowModel>(row => `slot-row-${row.slot}`),
    [],
  );
  const rowActivation = useMemo<TablePlugin<SlotRowModel>>(
    () => ({
      rowModel: "flat",
      transformBodyRow: (props, row) => {
        const isActive = row.slot === activeSlot;
        return {
          ...props,
          htmlProps: {
            ...props.htmlProps,
            ...({
              tabIndex: 0,
              "aria-current": isActive ? true : undefined,
              onClick: event => {
                if (
                  (event.target as HTMLElement).closest(
                    "input, button, a, select, textarea",
                  ) != null
                ) {
                  return;
                }
                lastRowRef.current = event.currentTarget;
                openInspector(row.slot);
              },
              onKeyDown: event => {
                if (event.target !== event.currentTarget) return;
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  lastRowRef.current = event.currentTarget;
                  openInspector(row.slot);
                }
              },
            } as HTMLAttributes<HTMLTableRowElement>),
          },
          xstyle: isActive
            ? [...props.xstyle, tableRowStyles.clickableRow, tableRowStyles.activeRow]
            : [...props.xstyle, tableRowStyles.clickableRow],
        };
      },
    }),
    [activeSlot],
  );

  const plugins = useMemo(
    () => ({
      columnSettings: columnPlugin,
      sort: sortPlugin,
      rowTestId,
      rowActivation,
    }),
    [columnPlugin, sortPlugin, rowTestId, rowActivation],
  );

  const allColumns = useMemo<
    Record<SlotColumnKey, TableColumn<SlotRowModel>>
  >(
    () => ({
      slot: {
        key: "slot",
        header: "Slot",
        width: proportional(1, { minWidth: 56 }),
        sortable: true,
        renderCell: row => (
          <HStack gap={1} vAlign="center">
            <Text weight="semibold" hasTabularNumbers>
              {row.slot}
            </Text>
            {row.auto ? (
              <Text
                type="supporting"
                color="secondary"
                data-testid={`slot-auto-marker-${row.slot}`}>
                auto
              </Text>
            ) : null}
          </HStack>
        ),
      },
      runtime: {
        key: "runtime",
        header: "Runtime",
        width: proportional(2, { minWidth: 155 }),
        sortable: true,
        renderCell: row => {
          // The row repeats the inspector's published deadline so an operator
          // can judge a wait without opening details. Display only: the server
          // owns the window.
          const remaining =
            row.runtime === "awaiting-supervisor" && row.deadlineLabel !== null
              ? ` · ${row.deadlineLabel} left`
              : "";
          return (
            <HStack gap={1.5} vAlign="center">
              <StatusDot variant={row.runtimeTone} label={row.runtimeDescription} />
              <VStack gap={0}>
                <Text>{row.runtimeLabel}</Text>
                {row.runtime === "awaiting-supervisor" ? (
                  <Text type="supporting" color="secondary">
                    {`waited ${row.waitedLabel}${remaining}`}
                  </Text>
                ) : null}
                {row.gatewayReasonLabel !== null ? (
                  <Text type="supporting" color="secondary">
                    {row.gatewayReasonLabel}
                  </Text>
                ) : null}
              </VStack>
            </HStack>
          );
        },
      },
      desired: {
        key: "desired",
        header: "Desired",
        width: proportional(1, { minWidth: 60 }),
        sortable: true,
        renderCell: row => <Text>{row.desired}</Text>,
      },
      bucket: {
        key: "bucket",
        header: "Bucket",
        width: proportional(1, { minWidth: 68 }),
        sortable: true,
        renderCell: row => (
          <Text hasTabularNumbers color="secondary">
            {row.bucketLabel}
          </Text>
        ),
      },
      country: {
        key: "country",
        header: "Country",
        width: proportional(1, { minWidth: 84 }),
        sortable: true,
        renderCell: row => <Text>{row.countryLabel}</Text>,
      },
      spent: {
        key: "spent",
        header: "Spent",
        width: proportional(1, { minWidth: 76 }),
        align: "end",
        sortable: true,
        renderCell: row => (
          <Text hasTabularNumbers>{row.spentLabel}</Text>
        ),
      },
      allowance: {
        key: "allowance",
        header: (
          <HStack gap={1} vAlign="center" hAlign="end">
            <Text>{ALLOWANCE_LABEL}</Text>
            <InfoTip content={ALLOWANCE_HELP} label={`About ${ALLOWANCE_LABEL}`} />
          </HStack>
        ),
        width: proportional(1, { minWidth: 60 }),
        align: "end",
        sortable: true,
        renderCell: row => (
          <Text hasTabularNumbers>{row.allowanceLabel}</Text>
        ),
      },
      supply: {
        key: "supply",
        header: "Supply",
        width: proportional(1, { minWidth: 110 }),
        sortable: true,
        renderCell: row => (
          <VStack gap={0}>
            <Text>{row.supplyReasonLabel}</Text>
            {row.cooldownLabel !== null ? (
              <Text type="supporting" color="secondary">
                {row.cooldownLabel}
              </Text>
            ) : null}
          </VStack>
        ),
      },
      age: {
        key: "age",
        header: "Age",
        width: proportional(1, { minWidth: 80 }),
        align: "end",
        sortable: true,
        renderCell: row => (
          <Text hasTabularNumbers color="secondary">
            {row.ageLabel}
          </Text>
        ),
      },
      run: {
        key: "run",
        header: "Run",
        width: proportional(1, { minWidth: 110 }),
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
    }),
    [],
  );

  const columns = useMemo(() => {
    const keys = isCompactSurface
      ? columnState.activeColumnKeys.filter(key => COMPACT_COLUMNS.has(key))
      : columnState.activeColumnKeys;
    return keys
      .map(key => allColumns[key])
      .filter((column): column is TableColumn<SlotRowModel> => Boolean(column));
  }, [allColumns, columnState.activeColumnKeys, isCompactSurface]);

  const activeView =
    activeSlot === null
      ? null
      : (visible.find(view => view.slot === activeSlot) ?? null);
  const activeRow =
    activeSlot === null
      ? null
      : (rows.find(row => row.slot === activeSlot) ?? null);
  const heldExits =
    activeRow === null ? [] : exitsHeldBySlot(exits, activeRow.slot);


  function closeInspector() {
    const previousRow = lastRowRef.current;
    setActiveSlot(null);
    requestAnimationFrame(() => previousRow?.focus());
  }

  const detailBody =
    activeRow === null || activeView === null ? null : (
      <VStack gap={0}>
        <Section variant="transparent" padding={4}>
          <HStack gap={2} vAlign="start">
            <StackItem size="fill">
              <VStack gap={2}>
                <HStack gap={1.5} vAlign="center">
                  <StatusDot
                    variant={activeRow.runtimeTone}
                    label={activeRow.runtimeDescription}
                  />
                  <Text type="supporting" color="secondary">
                    {activeRow.runtimeLabel}
                  </Text>
                </HStack>
                <Heading level={2}>{activeRow.slot}</Heading>
              </VStack>
            </StackItem>
            <IconButton
              label="Close details"
              variant="ghost"
              size="sm"
              icon={<Icon icon={XMarkIcon} size="sm" />}
              onClick={closeInspector}
              data-testid="slot-detail-close"
            />
          </HStack>
        </Section>

        <Divider />

        <Section variant="transparent" padding={4}>
          <VStack gap={4}>
            <Heading level={3}>Actions</Heading>
            <SlotControls
              slot={activeRow.slot}
              auto={activeRow.auto}
              actions={activeView.actions}
              defaults={defaults}
              commands={commands}
            />
            <VStack gap={1}>
              <Button
                label="Rotate an exit…"
                size="sm"
                variant="secondary"
                onClick={() => onOpenExits(activeRow.slot)}
                data-testid="open-exits-rotate"
              />
              <Text type="supporting" color="secondary">
                {`This spends one change from ${activeRow.slot}'s bucket.`}
              </Text>
            </VStack>
          </VStack>
        </Section>

        <Divider />

        <Section variant="transparent" padding={4}>
          <VStack gap={3}>
            <Heading level={3}>Held exits</Heading>
            {heldExits.length === 0 ? (
              <Text type="supporting" color="secondary" data-testid="slot-exits-empty">
                No held exits
              </Text>
            ) : (
              <VStack gap={2} data-testid="slot-exits">
                {heldExits.map(exit => {
                  const address = exitIdentity(exit);
                  return (
                    <VStack key={address} gap={0.5} data-testid={`slot-exit-${address}`}>
                      <Text hasTabularNumbers wordBreak="break-all">
                        {address}
                      </Text>
                      <ExitSourceTag exit={exit} testId={`slot-exit-source-${address}`} />
                    </VStack>
                  );
                })}
              </VStack>
            )}
          </VStack>
        </Section>

        <Divider />

        <Section variant="transparent" padding={4}>
          <MetadataList
            columns="single"
            label={{ position: "start", width: 104 }}>
            <MetadataListItem label="Runtime">
              <VStack gap={0.5}>
                <Text data-testid="slot-detail-phase">
                  {activeRow.runtimeLabel}
                </Text>
                {!activeRow.connected ? (
                  <Text type="supporting" color="secondary">
                    not connected
                  </Text>
                ) : null}
              </VStack>
            </MetadataListItem>
            <MetadataListItem label="Waited">
              <Text hasTabularNumbers>{activeRow.waitedLabel}</Text>
            </MetadataListItem>
            {activeRow.deadlineLabel === null ? null : (
              <MetadataListItem label="Deadline in">
                <Text hasTabularNumbers>{activeRow.deadlineLabel}</Text>
              </MetadataListItem>
            )}
            <MetadataListItem label="Kind">
              <Text data-testid="slot-detail-kind">{activeRow.kindLabel}</Text>
            </MetadataListItem>
            <MetadataListItem label="Desired">
              <Text data-testid={`desired-${activeRow.slot}`}>
                {activeRow.desired}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Bucket">
              <Text hasTabularNumbers>{activeRow.bucketLabel}</Text>
            </MetadataListItem>
            <MetadataListItem label="Spend">
              <Text hasTabularNumbers>{activeRow.spentLabel}</Text>
            </MetadataListItem>
            <MetadataListItem label={ALLOWANCE_LABEL}>
              <HStack gap={1} vAlign="center">
                <Text hasTabularNumbers>{activeRow.allowanceLabel}</Text>
                <InfoTip content={ALLOWANCE_HELP} label={`About ${ALLOWANCE_LABEL}`} />
              </HStack>
            </MetadataListItem>
            <MetadataListItem label="Supply">
              <VStack gap={0.5}>
                <Text data-testid="slot-detail-supply">{activeRow.supplyReasonLabel}</Text>
                {activeRow.cooldownLabel !== null ? (
                  <Text type="supporting" color="secondary">
                    {activeRow.cooldownLabel}
                  </Text>
                ) : null}
              </VStack>
            </MetadataListItem>
            <MetadataListItem label="Egress node">
              <Text data-testid="slot-detail-egress-node">
                {activeRow.egressNodeLabel}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="US exit tunnels">
              <Text hasTabularNumbers data-testid="slot-detail-exit-tunnels">
                {activeRow.exitTunnelsLabel}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Last refresh">
              <Text data-testid="slot-detail-last-refresh">
                {activeRow.lastRefreshLabel}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Online US nodes">
              <Text hasTabularNumbers data-testid="slot-detail-online-us">
                {activeRow.onlineUsLabel}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Tunnel cap">
              <Text hasTabularNumbers data-testid="slot-detail-tunnel-cap">
                {activeRow.tunnelCapLabel}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Tunnel status">
              <Text data-testid="slot-detail-tunnel-status">
                {activeRow.tunnelStatusLabel}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Tunnel skip">
              <Text data-testid="slot-detail-tunnel-skip">
                {activeRow.tunnelSkipLabel}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Tunnel failure">
              <Text data-testid="slot-detail-tunnel-failure">
                {activeRow.tunnelFailureLabel}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Tunnel cleanup">
              <Text data-testid="slot-detail-tunnel-cleanup">
                {activeRow.tunnelCleanupLabel}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Gateway">
              <Text data-testid="slot-detail-gateway">{activeRow.gatewayLabel}</Text>
            </MetadataListItem>
            <MetadataListItem label="Channel">
              <Text data-testid="slot-detail-channel">
                {activeRow.channelLabel ?? "—"}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Spawn decision">
              <Text data-testid="slot-detail-spawn-decision">
                {activeRow.spawnDecisionLabel ?? "—"}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Auto-spawn">
              <Text data-testid="slot-detail-auto-spawn">
                {activeRow.autoSpawnDecisionLabel ?? "—"}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Fresh yield">
              <Text data-testid="slot-detail-fresh-yield">
                {activeRow.freshYieldLabel ?? "—"}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Runner minutes">
              <Text data-testid="slot-detail-runner-minutes">
                {activeRow.runnerMinutesLabel ?? "—"}
              </Text>
            </MetadataListItem>
            <MetadataListItem label="Age">
              <Text hasTabularNumbers>{activeRow.ageLabel}</Text>
            </MetadataListItem>
            <MetadataListItem label="Last seen">
              <Timestamp
                value={Math.floor(activeView.lastSeen / 1000)}
                format="date_time"
              />
            </MetadataListItem>
            <MetadataListItem label="GitHub run">
              {activeRow.runHref === null ? (
                <Text color="secondary">—</Text>
              ) : (
                <Link
                  href={activeRow.runHref}
                  isExternalLink
                  label={`Open run ${activeRow.runLabel} on GitHub`}>
                  {activeRow.runLabel}
                </Link>
              )}
            </MetadataListItem>
          </MetadataList>
        </Section>

      </VStack>
    );

  const detailPanel =
    detailBody === null || isCompactSurface ? undefined : (
      <>
        <ResizeHandle
          resizable={detailWidth.props}
          isReversed
          isAlwaysVisible={false}
          label="Resize slot details"
          data-testid="slot-detail-handle"
        />
        <LayoutPanel
          resizable={detailWidth.props}
          hasDivider
          padding={0}
          label="Slot details"
          data-testid="slot-detail">
          {detailBody}
        </LayoutPanel>
      </>
    );

  const viewOptions = (
    <VStack gap={4}>
      <RadioList
        label="Density"
        value={density}
        onChange={value => setDensity(densityFrom(value))}>
        {DENSITY_OPTIONS.map(option => (
          <RadioListItem
            key={option.value}
            value={option.value}
            label={option.label}
          />
        ))}
      </RadioList>
      <Divider />
      <CheckboxList
        label="Columns"
        value={[...columnState.activeColumnKeys]}
        onChange={values => columnState.setActiveColumnKeys(values)}>
        {COLUMN_OPTIONS.map(option => (
          <CheckboxListItem
            key={option.key}
            value={option.key}
            label={option.label}
            isDisabled={option.isAlwaysVisible === true}
            data-testid={`slot-column-${option.key}`}
          />
        ))}
      </CheckboxList>
    </VStack>
  );

  return (
    <>
      <Layout
        height="fill"
        padding={0}
        end={detailPanel}
        header={
          <LayoutHeader hasDivider label="Slot totals, filters and table actions">
            <Section variant="transparent" padding={4}>
              <VStack gap={4}>
                <HStack gap={3} vAlign="center" wrap="wrap">
                  <StackItem size="fill">
                    <Heading level={1}>Slots</Heading>
                  </StackItem>
                </HStack>

                <PoolSummary totals={totals} hasActiveFilter={hasActiveFilter} />

                <HStack gap={3} vAlign="center" wrap="wrap">
                  <StackItem size="fill">
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      <TextInput
                        label="Search slots"
                        isLabelHidden
                        placeholder="Slot name, bucket or country"
                        size="sm"
                        width={260}
                        startIcon={MagnifyingGlassIcon}
                        value={query}
                        onChange={setQuery}
                        hasClear
                      />
                      <Selector
                        label="Runtime"
                        isLabelHidden
                        placeholder="Runtime"
                        size="sm"
                        width={180}
                        hasClear
                        value={runtimeFilter}
                        options={runtimeOptions}
                        onChange={setRuntimeFilter}
                      />
                      <Text type="supporting" color="secondary">
                        {filtered.length}{" "}
                        {filtered.length === 1 ? "slot" : "slots"}
                      </Text>
                      {hasActiveFilter ? (
                        <Text type="supporting" color="secondary">
                          •
                        </Text>
                      ) : null}
                      {hasActiveFilter ? (
                        <Link type="supporting" onClick={clearAll}>
                          Clear all
                        </Link>
                      ) : null}
                    </HStack>
                  </StackItem>

                  <Popover
                    label="View options"
                    placement="below"
                    alignment="end"
                    width={320}
                    content={viewOptions}>
                    <Button
                      label="View options"
                      variant="ghost"
                      size="sm"
                      endContent={<Icon icon={ChevronDownIcon} size="sm" />}
                    />
                  </Popover>
                </HStack>
              </VStack>
            </Section>
          </LayoutHeader>
        }
        content={
          // LayoutContent publishes --container-padding-inline-*; Table reads
          // it to bleed to the edges and re-insets its outer cells, so this
          // padding is the table's gutter.
          <LayoutContent padding={4} label="Slots">
            {visible.length === 0 ? (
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
            ) : filtered.length === 0 ? (
              <EmptyState
                title="No slots match these filters"
                description="Clear the search or runtime filter to see the rest of the inventory."
                icon={<Icon icon={MagnifyingGlassIcon} size="lg" />}
                actions={
                  <Button
                    label="Clear filters"
                    variant="primary"
                    onClick={clearAll}
                  />
                }
              />
            ) : (
              <Table<SlotRowModel>
                aria-label="Slots"
                data={sortedData}
                columns={columns}
                idKey="slot"
                density={density}
                dividers="rows"
                hasHover
                textOverflow="truncate"
                plugins={plugins}
                rowCount={sortedData.length}
              />
            )}
          </LayoutContent>
        }
      />

      {isCompactSurface && detailBody !== null ? (
        <BottomSheet
          isOpen
          onOpenChange={open => {
            if (!open) closeInspector();
          }}
          label="Slot details"
          height="tall"
          padding={0}>
          {detailBody}
        </BottomSheet>
      ) : null}
    </>
  );
}
