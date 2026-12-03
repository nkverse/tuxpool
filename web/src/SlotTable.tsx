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
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { Popover } from "@astryxdesign/core/Popover";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { ResizeHandle, useResizable } from "@astryxdesign/core/Resizable";
import { Section } from "@astryxdesign/core/Section";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import {
  Table,
  pixel,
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
import { useContainerReveal, useMediaQuery } from "@astryxdesign/core/hooks";
import {
  ArrowDownTrayIcon,
  ChevronDownIcon,
  PlayIcon,
  StopIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";

import type {
  CommandRecord,
  PoolDefaults,
  SlotView,
} from "./protocol.ts";
import { commandRowModels } from "./command-log-model.ts";
import { SlotControls } from "./SlotControls.tsx";
import type { SlotCommandIntent } from "./SlotControls.tsx";
import { drainAction, startAction, stopAction } from "./slot-controls-model.ts";
import { deriveSlotRows, slotRowModel } from "./slot-table-model.ts";
import type { SlotRowModel } from "./slot-table-model.ts";
import { rowTestIdPlugin } from "./table-plugins.ts";
import type { PoolTotals } from "./totals";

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
  /** The seven pool-wide metrics shown above the table. */
  totals: PoolTotals;
  /** A reconnecting feed must not disable control actions. */
  isFeedDown: boolean;
  onOpenConfig: () => void;
  /** Rotate is exit-scoped, so this hands a slot focus to Exits. */
  onOpenExits: (slot: string) => void;
}

type SlotColumnKey =
  | "slot"
  | "phase"
  | "desired"
  | "bucket"
  | "country"
  | "spent"
  | "allowance"
  | "age"
  | "run"
  | "actions";

type SlotDensity = "compact" | "balanced" | "spacious";
type PendingIntent = SlotCommandIntent & { slot: string };

const DEFAULT_COLUMNS: SlotColumnKey[] = [
  "slot",
  "phase",
  "desired",
  "bucket",
  "allowance",
  "actions",
];

const COLUMN_OPTIONS: ReadonlyArray<ColumnSettingsOption<SlotColumnKey>> = [
  { key: "slot", label: "Slot", isAlwaysVisible: true },
  { key: "phase", label: "Phase" },
  { key: "desired", label: "Desired" },
  { key: "bucket", label: "Bucket" },
  { key: "country", label: "Country" },
  { key: "spent", label: "Spent" },
  { key: "allowance", label: "Allowance" },
  { key: "age", label: "Age" },
  { key: "run", label: "Run" },
  { key: "actions", label: "Actions", isAlwaysVisible: true },
];

const DENSITY_OPTIONS: ReadonlyArray<{ value: SlotDensity; label: string }> = [
  { value: "compact", label: "Compact" },
  { value: "balanced", label: "Balanced" },
  { value: "spacious", label: "Spacious" },
];

const MATRIX_COLUMNS = [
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

const COMPACT_SURFACE_QUERY =
  "(max-width: 768px), (max-width: 1024px) and (pointer: coarse) and (hover: none)";

function PoolStatStrip({ totals }: { totals: PoolTotals }) {
  return (
    <HStack gap={4} vAlign="start">
      {MATRIX_COLUMNS.map(column => {
        const value = totals[column.key];
        const display = value === null ? "unmetered" : String(value);
        return (
          <StackItem key={column.key} size="fill">
            <VStack gap={1}>
              <Text type="label" color="secondary">
                {column.label}
              </Text>
              <Text
                size="2xl"
                weight="semibold"
                hasTabularNumbers={typeof value === "number"}
                data-testid={column.testId}>
                {display}
              </Text>
            </VStack>
          </StackItem>
        );
      })}
    </HStack>
  );
}

/** Dense slot inventory: what each slot is doing, asked for and spending. */
export function SlotTable({
  slots,
  configSlots,
  repo,
  now,
  defaults,
  commands,
  totals,
  isFeedDown,
  onOpenConfig,
  onOpenExits,
}: SlotTableProps) {
  const isCompactSurface = useMediaQuery(COMPACT_SURFACE_QUERY);
  const detailWidth = useResizable({
    defaultSize: 320,
    minSize: 320,
    maxSize: 560,
  });
  const { getContainerProps, getContentRevealProps } = useContainerReveal();

  const [query, setQuery] = useState("");
  const [phaseFilter, setPhaseFilter] = useState<string | null>(null);
  const [density, setDensity] = useState<SlotDensity>("compact");
  const [activeSlot, setActiveSlot] = useState<string | null>(null);
  const [hoveredSlot, setHoveredSlot] = useState<string | null>(null);
  const [pendingIntent, setPendingIntent] = useState<PendingIntent | null>(
    null,
  );
  const [activeColumns, setActiveColumns] =
    useState<SlotColumnKey[]>(DEFAULT_COLUMNS);
  const lastRowRef = useRef<HTMLTableRowElement | null>(null);
  const intentKey = useRef(0);

  const visible = useMemo(
    () => deriveSlotRows(configSlots, slots, now),
    [configSlots, slots, now],
  );
  const rows = useMemo(
    () => visible.map(slot => slotRowModel(slot, now, repo)),
    [visible, now, repo],
  );

  const phaseOptions = useMemo(() => {
    const labels = new Set<string>();
    for (const row of rows) labels.add(row.phaseLabel);
    return [...labels].sort((a, b) => a.localeCompare(b));
  }, [rows]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter(row => {
      if (phaseFilter !== null && row.phaseLabel !== phaseFilter) return false;
      if (needle === "") return true;
      return (
        row.slot.toLowerCase().includes(needle) ||
        row.bucketLabel.toLowerCase().includes(needle) ||
        row.countryLabel.toLowerCase().includes(needle)
      );
    });
  }, [rows, query, phaseFilter]);

  const comparators = useMemo(
    () => ({
      spent: ((a, b) => Number(a.spentLabel) - Number(b.spentLabel)) as TableSortComparator<SlotRowModel>,
      allowance: ((a, b) => allowanceRank(a) - allowanceRank(b)) as TableSortComparator<SlotRowModel>,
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

  function openInspector(slot: string, action?: SlotCommandIntent["action"]) {
    setActiveSlot(slot);
    setPendingIntent(
      action === undefined
        ? null
        : { slot, action, key: (intentKey.current += 1) },
    );
  }

  const rowTestId = useMemo(
    () => rowTestIdPlugin<SlotRowModel>(row => `slot-row-${row.slot}`),
    [],
  );
  const rowActivation = useMemo<TablePlugin<SlotRowModel>>(
    () => ({
      transformBodyRow: (props, row) => {
        const isActive = row.slot === activeSlot;
        const container = getContainerProps({
          // Force the same active state the CSS hover branch would set, so a
          // pointer reveal works even where the environment reports no hover.
          forceState: hoveredSlot === row.slot ? "active" : undefined,
        });
        return {
          ...props,
          htmlProps: {
            ...props.htmlProps,
            ...({
              tabIndex: 0,
              "aria-current": isActive ? true : undefined,
              className:
                [props.htmlProps.className, container.className]
                  .filter(Boolean)
                  .join(" ") || undefined,
              style: { ...props.htmlProps.style, ...container.style },
              onMouseEnter: () => setHoveredSlot(row.slot),
              onMouseLeave: () =>
                setHoveredSlot(current => (current === row.slot ? null : current)),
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
        };
      },
    }),
    [activeSlot, hoveredSlot, getContainerProps],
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
          <Text weight="semibold" hasTabularNumbers>
            {row.slot}
          </Text>
        ),
      },
      phase: {
        key: "phase",
        header: "Phase",
        width: proportional(2, { minWidth: 155 }),
        sortable: true,
        renderCell: row => (
          <HStack gap={1.5} vAlign="center">
            <StatusDot variant={row.phaseTone} label={row.phaseDescription} />
            <Text>{row.phaseLabel}</Text>
          </HStack>
        ),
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
        header: "Allowance",
        width: proportional(1, { minWidth: 60 }),
        align: "end",
        sortable: true,
        renderCell: row => (
          <Text hasTabularNumbers>{row.allowanceLabel}</Text>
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
      actions: {
        key: "actions",
        header: "Actions",
        width: pixel(84),
        align: "end",
        renderCell: row => {
          const start = startAction({
            desired: row.desired,
            connected: row.connected,
          });
          const stop = stopAction({
            desired: row.desired,
            connected: row.connected,
          });
          const drain = drainAction({
            connected: row.connected,
            phase: row.phase,
          });
          const primary: {
            action: SlotCommandIntent["action"];
            label: string;
            enabled: boolean;
          } = start.enabled
            ? { action: "start", label: start.label, enabled: true }
            : stop.enabled
              ? { action: "stop", label: stop.label, enabled: true }
              : { action: "drain", label: drain.label, enabled: drain.enabled };
          const others = [
            { action: "start" as const, label: start.label, enabled: start.enabled },
            { action: "stop" as const, label: stop.label, enabled: stop.enabled },
            { action: "drain" as const, label: drain.label, enabled: drain.enabled },
          ].filter(item => item.action !== primary.action);

          return (
            <HStack
              {...getContentRevealProps()}
              gap={1}
              vAlign="center"
              hAlign="end"
              width="100%"
              data-testid={`row-actions-${row.slot}`}>
              <IconButton
                label={primary.label}
                size="sm"
                variant="secondary"
                isDisabled={!primary.enabled}
                icon={
                  <Icon
                    icon={
                      primary.action === "start"
                        ? PlayIcon
                        : primary.action === "stop"
                          ? StopIcon
                          : ArrowDownTrayIcon
                    }
                    size="sm"
                  />
                }
                onClick={() => openInspector(row.slot, primary.action)}
                data-testid={`row-${primary.action}-${row.slot}`}
              />
              <MoreMenu
                size="sm"
                label={`Actions for ${row.slot}`}
                items={others.map(item => ({
                  id: item.action,
                  label: item.label,
                  isDisabled: !item.enabled,
                  onClick: () => openInspector(row.slot, item.action),
                }))}
              />
            </HStack>
          );
        },
      },
    }),
    [getContentRevealProps],
  );

  const columns = useMemo(
    () =>
      columnState.activeColumnKeys
        .map(key => allColumns[key])
        .filter((column): column is TableColumn<SlotRowModel> => Boolean(column)),
    [allColumns, columnState.activeColumnKeys],
  );

  const activeView =
    activeSlot === null
      ? null
      : (visible.find(view => view.slot === activeSlot) ?? null);
  const activeRow =
    activeSlot === null
      ? null
      : (rows.find(row => row.slot === activeSlot) ?? null);

  const recentCommands = useMemo(
    () =>
      activeSlot === null
        ? []
        : commandRowModels(
            commands.filter(command => command.slot === activeSlot),
          ).slice(-8),
    [activeSlot, commands],
  );

  function closeInspector() {
    const previousRow = lastRowRef.current;
    setActiveSlot(null);
    setPendingIntent(null);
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
                    variant={activeRow.phaseTone}
                    label={activeRow.phaseDescription}
                  />
                  <Text type="supporting" color="secondary">
                    {activeRow.phaseLabel}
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
              start={startAction({
                desired: activeRow.desired,
                connected: activeRow.connected,
              })}
              stop={stopAction({
                desired: activeRow.desired,
                connected: activeRow.connected,
              })}
              drain={drainAction({
                connected: activeRow.connected,
                phase: activeRow.phase,
              })}
              defaults={defaults}
              commands={commands}
              pendingIntent={
                pendingIntent?.slot === activeRow.slot ? pendingIntent : null
              }
              onIntentHandled={() => setPendingIntent(null)}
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
          <MetadataList
            columns="single"
            label={{ position: "start", width: 104 }}>
            <MetadataListItem label="Phase">
              <VStack gap={0.5}>
                <Text data-testid="slot-detail-phase">
                  {activeRow.phaseLabel}
                </Text>
                {!activeRow.connected ? (
                  <Text type="supporting" color="secondary">
                    not connected
                  </Text>
                ) : null}
              </VStack>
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
            <MetadataListItem label="Allowance">
              <Text hasTabularNumbers>{activeRow.allowanceLabel}</Text>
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

        <Divider />

        <Section variant="transparent" padding={4}>
          <VStack gap={3}>
            <Heading level={3}>Recent commands</Heading>
            {recentCommands.length === 0 ? (
              <Text type="supporting" color="secondary">
                No commands for this slot yet.
              </Text>
            ) : (
              recentCommands.map(command => (
                <HStack key={command.id} gap={3} vAlign="start">
                  <Text
                    type="supporting"
                    color="secondary"
                    hasTabularNumbers>
                    {command.timeLabel}
                  </Text>
                  <StackItem size="fill">
                    <VStack gap={1}>
                      <HStack gap={2} vAlign="center">
                        <Text weight="medium">{command.actionLabel}</Text>
                        <Text type="supporting" color="secondary">
                          {command.statusLabel}
                        </Text>
                      </HStack>
                      <Text
                        type="supporting"
                        color={command.hasResult ? undefined : "secondary"}
                        maxLines={2}>
                        {command.resultLabel}
                      </Text>
                    </VStack>
                  </StackItem>
                </HStack>
              ))
            )}
          </VStack>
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
        onChange={value => setDensity(value as SlotDensity)}>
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

                <PoolStatStrip totals={totals} />

                <HStack gap={3} vAlign="center" wrap="wrap">
                  <StackItem size="fill">
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      <TextInput
                        label="Search slots"
                        isLabelHidden
                        placeholder="Slot name, bucket or country"
                        size="sm"
                        width={260}
                        value={query}
                        onChange={setQuery}
                        hasClear
                      />
                      <Selector
                        label="Phase"
                        isLabelHidden
                        placeholder="Phase"
                        size="sm"
                        width={180}
                        hasClear
                        value={phaseFilter}
                        options={phaseOptions}
                        onChange={setPhaseFilter}
                      />
                      <Text type="supporting" color="secondary">
                        {filtered.length}{" "}
                        {filtered.length === 1 ? "slot" : "slots"}
                      </Text>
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
          <LayoutContent padding={4}>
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
                description="Clear the search or phase filter to see the rest of the inventory."
                actions={
                  <Button
                    label="Clear filters"
                    variant="secondary"
                    onClick={() => {
                      setQuery("");
                      setPhaseFilter(null);
                    }}
                  />
                }
              />
            ) : (
              <VStack gap={3}>
                {isFeedDown && (
                  <Text
                    type="supporting"
                    color="secondary"
                    data-testid="commands-lag-note">
                    The live feed is down. Commands still send over HTTP, but
                    results may lag until the feed reconnects.
                  </Text>
                )}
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
              </VStack>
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

function allowanceRank(row: SlotRowModel): number {
  if (row.allowanceLabel === "—") return Number.MAX_SAFE_INTEGER;
  if (row.allowanceLabel === "unmetered") return Number.MAX_SAFE_INTEGER - 1;
  return Number(row.allowanceLabel);
}
