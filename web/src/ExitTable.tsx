import { useEffect, useMemo, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";

import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Badge } from "@astryxdesign/core/Badge";
import { BottomSheet } from "@astryxdesign/core/BottomSheet";
import { Button } from "@astryxdesign/core/Button";
import { CheckboxList, CheckboxListItem } from "@astryxdesign/core/CheckboxList";
import { Divider } from "@astryxdesign/core/Divider";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import {
  Layout,
  LayoutContent,
  LayoutHeader,
  LayoutPanel,
  StackItem,
} from "@astryxdesign/core/Layout";
import { TextInput } from "@astryxdesign/core/TextInput";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { Popover } from "@astryxdesign/core/Popover";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { ResizeHandle, useResizable } from "@astryxdesign/core/Resizable";
import { Section } from "@astryxdesign/core/Section";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Timestamp } from "@astryxdesign/core/Timestamp";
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
} from "@astryxdesign/core/Table";
import { Heading, Text } from "@astryxdesign/core/Text";
import { Token } from "@astryxdesign/core/Token";
import { useAnnounce, useMediaQuery } from "@astryxdesign/core/hooks";
import { colorVars } from "@astryxdesign/core/theme/tokens.stylex";
import {
  ChevronDownIcon,
  MagnifyingGlassIcon,
  ServerStackIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";

import { sendCommand, submitCommandRequest } from "./commands.ts";
import { formatAge } from "./format.ts";
import {
  actionProgressLabel,
  commandStatusText,
  latestSlotCommand,
} from "./slot-controls-model.ts";
import { requestErrorText, requestProgressText } from "./request-model.ts";
import type {
  ExitRecord,
  LeaseView,
  PoolSnapshot,
  SlotView,
} from "@tuxpool/protocol";
import {
  leaseByExit,
  leaseErrorCount,
  leaseIdentity,
} from "./exit-lease-model.ts";
import {
  exitAddress,
  exitSourceDisplay,
} from "./exit-source-model.ts";
import type { ExitSource } from "@tuxpool/protocol";
import { useRequest } from "./use-request.ts";
import {
  COMPACT_SURFACE_QUERY,
  DENSITY_OPTIONS,
  densityFrom,
} from "./table-view.ts";
import type { Density } from "./table-view.ts";
import { headerTestIdPlugin, rowTestIdPlugin } from "./table-plugins.ts";
import { tableRowStyles } from "./table-row-styles.ts";

const ALL = "all";
const UNKNOWN_COUNTRY = "unknown";
const DASH = "—";

/** One row after the snapshot's raw exit has been made display-ready. */
type ExitRow = {
  id: string;
  /** The rotate argument: the runner matches on IP, not IP:port. */
  ip: string;
  address: string;
  /** Read-only source label; missing legacy data falls back to tuxler. */
  source: ExitSource;
  sourceLabel: ExitSource;
  /** Free-feed secondary attribution for a P2P Exit, or null. */
  sourceFeed: string | null;
  /** The relay server that serves the port; the address a consumer dials. */
  relayHost: string | null;
  /** 0 is a root lease, 1 is a child; null predates the field. */
  depth: number | null;
  city: string;
  /** The relay's claimed country; the Country column and its filter. */
  country: string;
  rawCountry: string | null;
  slot: string;
  age: string;
  /** Numeric age for sorting; the visible value is formatted. */
  ageMs: number;
  live: boolean;
  /** The country the slot asked for: ISO-2, `any`, or null when unsaid. */
  requestedCountry: string | null;
  registryCountry: string | null;
  /** The Lease id and consumer, or null when offered; sorts on the same text. */
  leaseLabel: string | null;
  /** The geo endpoint's country on the last probe. */
  probedCountry: string;
  rawProbedCountry: string | null;
  lastProbeAt: number | null;
  probeFailure: string | null;
  probeOk: boolean;
  /** `live` alone is not evidence: the state needs a passing probe too. */
  verified: boolean;
  /** Hover text for the verification state; carries the probe evidence. */
  probeTooltip: string;
};

type ExitColumnKey =
  | "address"
  | "role"
  | "city"
  | "country"
  | "lease"
  | "probe"
  | "verified"
  | "slot"
  | "age"
  | "live";

// The default columns fit beside the open Inspector at 1280 and 1440: their
// floors are Exit 120 + Role 80 + Country 96 + Lease 120 + Status 104 = 520px,
// against a 600px table region at 1280 (300px rail, 380px panel) and 760px at
// 1440, so Status stays reachable without horizontal scrolling. City, Probe,
// Verified and Slot stay toggleable, First seen stays opt-in, and the Inspector
// already carries all of them.
const DEFAULT_COLUMNS: ExitColumnKey[] = [
  "address",
  "role",
  "country",
  "lease",
  "live",
];

/**
 * The table template hides secondary columns on a compact surface rather than
 * letting the row scroll sideways. These are the columns an operator still
 * needs to identify and act on an exit from a phone.
 */
const COMPACT_COLUMNS: ReadonlySet<ExitColumnKey> = new Set([
  "address",
  "live",
  "slot",
]);

/** The lease type, so a root lease never has to be told apart by its IP. */
function roleLabel(depth: number | null): string {
  if (depth === 0) return "Root";
  if (depth !== null && depth >= 1) return "Child";
  return DASH;
}

const styles = stylex.create({
  pageShell: {
    height: "100%",
    minHeight: 0,
  },
  filterFill: {
    backgroundColor: colorVars["--color-overlay-pressed"],
  },
  detailPanel: {
    minWidth: 0,
  },
  // A long address is one token: let it break inside the token so the cell
  // wraps (ticket 62) instead of clipping mid-string.
  addressCell: {
    whiteSpace: "normal",
    overflowWrap: "anywhere",
    wordBreak: "break-all",
  },
});

function rowFrom(
  exit: ExitRecord,
  now: number,
  lease: LeaseView | null,
): ExitRow {
  const country = exit.country === "" ? null : exit.country;
  const city = exit.city === "" ? null : exit.city;
  const probedCountry =
    exit.probedCountry === undefined || exit.probedCountry === ""
      ? null
      : exit.probedCountry;
  const lastProbeAt = exit.lastProbeAt ?? null;
  const probeFailure = exit.probeFailure ?? null;
  const probeOk = exit.probeOk === true;
  const verified = exit.live && probeOk;
  const probeAge = lastProbeAt === null ? null : formatAge(now - lastProbeAt);
  const probeAgeLabel =
    lastProbeAt === null
      ? "No probe recorded"
      : probeAge === DASH
        ? "Last probe recorded"
        : `Last probe ${probeAge} ago`;
  const unverifiedReason =
    probeFailure ??
    (probeOk ? "probe evidence is stale" : "no passing probe on record");
  const probeTooltip = [
    probeAgeLabel,
    verified ? null : unverifiedReason,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
  const ageMs = now - exit.firstSeen;
  const identity = exitAddress(exit);
  const sourceView = exitSourceDisplay(exit);
  return {
    id: identity,
    ip: exit.ip,
    address: identity,
    source: sourceView.source,
    sourceLabel: sourceView.label,
    sourceFeed: sourceView.secondary,
    relayHost:
      exit.relayHost === undefined || exit.relayHost === ""
        ? null
        : exit.relayHost,
    depth: exit.depth ?? null,
    city: city ?? DASH,
    country: country ?? DASH,
    rawCountry: country,
    slot: exit.slot,
    age: formatAge(ageMs),
    ageMs,
    live: exit.live,
    requestedCountry: exit.requestedCountry ?? null,
    registryCountry: exit.registryCountry ?? null,
    leaseLabel: leaseIdentity(lease ?? undefined),
    probedCountry: probedCountry ?? DASH,
    rawProbedCountry: probedCountry,
    lastProbeAt,
    probeFailure,
    probeOk,
    verified,
    probeTooltip,
  };
}

function columnsFor(): Record<ExitColumnKey, TableColumn<ExitRow>> {
  return {
    address: {
      key: "address",
      header: "Exit",
      width: proportional(2, { minWidth: 120 }),
      sortable: true,
      renderCell: row => (
        <VStack gap={0.5}>
          <Text
            hasTabularNumbers
            display="block"
            textWrap="wrap"
            wordBreak="break-all"
            xstyle={styles.addressCell}
            data-testid={`exit-address-${row.address}`}>
            {row.address}
          </Text>
          <HStack
            gap={1}
            vAlign="center"
            wrap="wrap"
            data-testid={`exit-source-${row.address}`}>
            <Token
              label={row.sourceLabel}
              size="sm"
              color={row.source === "p2p-residential" ? "blue" : "gray"}
            />
            {row.sourceFeed === null ? null : (
              <Text type="supporting" color="secondary">
                {row.sourceFeed}
              </Text>
            )}
          </HStack>
        </VStack>
      ),
    },
    role: {
      key: "role",
      header: "Role",
      width: pixel(80),
      sortable: { sortKey: "depth" },
      renderCell: row => (
        <Text
          color={row.depth === null ? "secondary" : undefined}
          data-testid={`exit-role-${row.address}`}>
          {roleLabel(row.depth)}
        </Text>
      ),
    },
    city: {
      key: "city",
      header: "City",
      width: proportional(1, { minWidth: 120 }),
      sortable: true,
      renderCell: row => (
        <Text color={row.city === DASH ? "secondary" : undefined}>{row.city}</Text>
      ),
    },
    country: {
      key: "country",
      header: "Country",
      width: pixel(96),
      sortable: true,
      renderCell: row => (
        <Text color={row.country === DASH ? "secondary" : undefined}>
          {row.country}
        </Text>
      ),
    },
    lease: {
      key: "lease",
      header: "Lease",
      width: pixel(120),
      sortable: { sortKey: "leaseLabel" },
      renderCell: row => (
        <Text
          color={row.leaseLabel === null ? "secondary" : undefined}
          maxLines={1}
          data-testid={`exit-lease-${row.address}`}>
          {row.leaseLabel ?? "Unleased"}
        </Text>
      ),
    },
    probe: {
      key: "probe",
      header: "Probe",
      width: pixel(88),
      sortable: { sortKey: "rawProbedCountry" },
      renderCell: row => (
        <Text
          color={row.rawProbedCountry === null ? "secondary" : undefined}
          data-testid={`exit-probe-${row.address}`}>
          {row.probedCountry}
        </Text>
      ),
    },
    verified: {
      key: "verified",
      header: "Verified",
      width: pixel(120),
      sortable: true,
      renderCell: row => (
        <HStack
          gap={2}
          vAlign="center"
          data-testid={`exit-verified-${row.address}`}>
          <StatusDot
            variant={row.verified ? "success" : "warning"}
            label={row.verified ? "verified" : "unverified"}
            tooltip={row.probeTooltip}
          />
          <Text weight="medium" color={row.verified ? undefined : "secondary"}>
            {row.verified ? "Verified" : "Unverified"}
          </Text>
        </HStack>
      ),
    },
    slot: {
      key: "slot",
      header: "Slot",
      width: pixel(80),
      sortable: true,
    },
    age: {
      key: "age",
      header: "First seen",
      width: proportional(1, { minWidth: 100 }),
      align: "end",
      sortable: { sortKey: "ageMs" },
      renderCell: row => <Text hasTabularNumbers>{row.age}</Text>,
    },
    live: {
      key: "live",
      header: "Status",
      width: pixel(104),
      sortable: true,
      renderCell: row => (
        <HStack gap={2} vAlign="center">
          <StatusDot
            variant={row.live ? "success" : "neutral"}
            label={row.live ? "leasable" : "held"}
          />
          <Text weight="medium" color={row.live ? undefined : "secondary"}>
            {row.live ? "leasable" : "held"}
          </Text>
        </HStack>
      ),
    },
  };
}

const rowTestId = rowTestIdPlugin<ExitRow>(row => `exit-row-${row.address}`);
const headerTestId = headerTestIdPlugin<ExitRow>(
  column => `exit-sort-${column.key}`,
);

/** The slot/country selectors plus the free-text query, as one predicate. */
function rowMatchesFilters(
  row: ExitRow,
  slotFilter: string,
  countryFilter: string,
  needle: string,
): boolean {
  if (slotFilter !== ALL && row.slot !== slotFilter) return false;
  if (countryFilter === UNKNOWN_COUNTRY) {
    if (row.rawCountry !== null) return false;
  } else if (countryFilter !== ALL && row.rawCountry !== countryFilter) {
    return false;
  }
  if (needle === "") return true;
  return [
    row.address,
    row.slot,
    row.city,
    row.country,
    row.probedCountry,
    row.sourceLabel,
    row.sourceFeed ?? "",
    row.leaseLabel ?? "Unleased",
  ].some(field => field.toLowerCase().includes(needle));
}

export interface ExitTableProps {
  /** The current live snapshot; every socket message replaces it. */
  snapshot: PoolSnapshot;
  /** A slot focus handed over by the slot inspector. */
  initialSlotFilter?: string;
}

/**
 * The exit inventory as the filterable-table template: the template's filter
 * bar, column picker and density control over a full-bleed table, with a
 * resizable inspector for rotate.
 */
export function ExitTable({
  snapshot,
  initialSlotFilter,
}: ExitTableProps) {
  const [slotFilter, setSlotFilter] = useState<string>(
    initialSlotFilter ?? ALL,
  );
  const [countryFilter, setCountryFilter] = useState<string>(ALL);
  const [query, setQuery] = useState("");
  const [activeColumns, setActiveColumns] =
    useState<ExitColumnKey[]>(DEFAULT_COLUMNS);
  const [density, setDensity] = useState<Density>("balanced");
  const [activeId, setActiveId] = useState<string | null>(null);
  /** The rotate dialog's target id; the row is resolved from the snapshot. */
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const rotateRequest = useRequest(snapshot.commands);
  const announce = useAnnounce();
  const announceCount = useAnnounce({ hasReplace: true });
  const announced = useRef(new Map<string, string>());
  const detailWidth = useResizable({
    defaultSize: 380,
    minSize: 320,
    maxSize: 560,
  });
  const isCompactSurface = useMediaQuery(COMPACT_SURFACE_QUERY);

  const slotByName = useMemo(() => {
    const map = new Map<string, SlotView>();
    for (const slot of snapshot.slots) map.set(slot.slot, slot);
    return map;
  }, [snapshot.slots]);

  const rows = useMemo(
    () => {
      const leased = leaseByExit(snapshot.leases);
      return snapshot.exits
        .map(exit =>
          rowFrom(
            exit,
            snapshot.now,
            leased.get(exitAddress(exit)) ?? null,
          ),
        )
        .sort(
          (a, b) =>
            a.slot.localeCompare(b.slot) || a.address.localeCompare(b.address),
        );
    },
    [snapshot.exits, snapshot.leases, snapshot.now],
  );

  const slotOptions = useMemo(() => {
    const names = new Set(snapshot.slots.map(slot => slot.slot));
    for (const exit of snapshot.exits) names.add(exit.slot);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [snapshot.slots, snapshot.exits]);

  const countryOptions = useMemo(() => {
    const countries = new Set<string>();
    let hasUnknown = false;
    for (const exit of snapshot.exits) {
      if (exit.country === null || exit.country === "") hasUnknown = true;
      else countries.add(exit.country);
    }
    return {
      countries: [...countries].sort((a, b) => a.localeCompare(b)),
      hasUnknown,
    };
  }, [snapshot.exits]);

  // A selection whose option disappeared with the snapshot must not silently
  // filter against something the operator can no longer see.
  useEffect(() => {
    if (slotFilter !== ALL && !slotOptions.includes(slotFilter)) {
      setSlotFilter(ALL);
    }
  }, [slotFilter, slotOptions]);

  useEffect(() => {
    const known =
      countryFilter === ALL ||
      countryFilter === UNKNOWN_COUNTRY ||
      countryOptions.countries.includes(countryFilter);
    if (!known) setCountryFilter(ALL);
  }, [countryFilter, countryOptions]);

  // The snapshot's record for the id this dialog issued, or the newest rotate
  // the snapshot holds. A rotate that removes its row still reports its ack
  // above the table, because the row is not the command's home.
  const latestRotate = useMemo(() => {
    if (rotateRequest.serverId !== null) {
      return (
        snapshot.commands.find(
          command => command.id === rotateRequest.serverId,
        ) ?? null
      );
    }
    return latestSlotCommand(snapshot.commands, null, "rotate");
  }, [rotateRequest.serverId, snapshot.commands]);

  useEffect(() => {
    const id = rotateRequest.serverId;
    if (id === null) return;
    const record = snapshot.commands.find(command => command.id === id);
    if (record === undefined) return;
    const key = `${record.status}|${record.result ?? ""}`;
    if (announced.current.get(record.id) === key) return;
    announced.current.set(record.id, key);
    announce(`Rotate ${record.arg ?? "exit"} ${commandStatusText(record)}`);
  }, [rotateRequest.serverId, snapshot.commands, announce]);

  function openRotate(row: ExitRow) {
    rotateRequest.reset();
    setConfirmId(row.id);
  }

  // The dialog describes the exit the snapshot holds now, not a copy from when
  // it opened. A disappeared exit closes the dialog rather than ageing silently.
  const confirmExit =
    confirmId === null
      ? undefined
      : snapshot.exits.find(exit => exitAddress(exit) === confirmId);

  useEffect(() => {
    if (confirmId === null || confirmExit !== undefined) return;
    setConfirmId(null);
    rotateRequest.reset();
  }, [confirmId, confirmExit]);

  async function confirmRotate() {
    if (confirmExit === undefined || rotateRequest.isPending) return;
    const exit = confirmExit;
    await rotateRequest.submit({
      awaitsSnapshot: true,
      run: () =>
        submitCommandRequest(
          { action: "rotate", slot: exit.slot, arg: exit.ip },
          sendCommand,
        ),
    });
    // Close on refusal as well as acceptance: a recordless refusal stays
    // visible in the header rotate-status line instead of behind the dialog.
    setConfirmId(null);
  }

  const filtered = useMemo(
    () =>
      rows.filter(row =>
        rowMatchesFilters(
          row,
          slotFilter,
          countryFilter,
          query.trim().toLowerCase(),
        ),
      ),
    [rows, slotFilter, countryFilter, query],
  );

  const handleSearchChange = (value: string) => {
    setQuery(value);
    const count = rows.filter(row =>
      rowMatchesFilters(
        row,
        slotFilter,
        countryFilter,
        value.trim().toLowerCase(),
      ),
    ).length;
    announceCount(`${count} ${count === 1 ? "exit" : "exits"}`);
  };

  const allColumns = useMemo(() => columnsFor(), []);
  const columnOptions = useMemo<ColumnSettingsOption<ExitColumnKey>[]>(
    () =>
      (Object.keys(allColumns) as ExitColumnKey[]).map(key => ({
        key,
        label: String(allColumns[key].header),
        ...(key === "address" ? { isAlwaysVisible: true } : {}),
      })),
    [allColumns],
  );
  const columnState = useTableColumnSettingsState<ExitColumnKey>({
    columns: columnOptions,
    activeColumnKeys: activeColumns,
    onChangeActiveColumnKeys: keys => setActiveColumns([...keys]),
    defaultColumnKeys: DEFAULT_COLUMNS,
  });
  const columnPlugin = useTableColumnSettings<ExitRow, ExitColumnKey>(
    columnState.columnSettingsConfig,
  );

  const { sortedData, sortConfig } = useTableSortableState<ExitRow>({
    data: filtered,
    defaultSort: [
      { sortKey: "slot", direction: "ascending" },
      { sortKey: "address", direction: "ascending" },
    ],
  });
  const sortPlugin = useTableSortable<ExitRow>(sortConfig);

  const rowActivationPlugin = useMemo<TablePlugin<ExitRow>>(
    () => ({
      rowModel: "flat",
      transformBodyRow: (props, item) => {
        const isActive = item.id === activeId;
        return {
          ...props,
          htmlProps: {
            ...props.htmlProps,
            tabIndex: 0,
            "aria-current": isActive ? true : undefined,
            onClick: event => {
              // Controls inside the row own their own clicks.
              if (
                (event.target as HTMLElement).closest(
                  "input, button, a, select, textarea",
                ) != null
              ) {
                return;
              }
              setActiveId(item.id);
            },
            onKeyDown: event => {
              // Only when the row itself has focus, so an inner control keeps
              // its own key handling.
              if (event.target !== event.currentTarget) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                setActiveId(item.id);
              }
            },
          },
          xstyle: isActive
            ? [...props.xstyle, tableRowStyles.clickableRow, tableRowStyles.activeRow]
            : [...props.xstyle, tableRowStyles.clickableRow],
        };
      },
    }),
    [activeId],
  );

  const plugins = useMemo<Record<string, TablePlugin<ExitRow>>>(
    () => ({
      sort: sortPlugin,
      columnSettings: columnPlugin,
      rowTestId,
      headerTestId,
      rowActivation: rowActivationPlugin,
    }),
    [sortPlugin, columnPlugin, rowActivationPlugin],
  );

  const columns = useMemo(() => {
    const keys = isCompactSurface
      ? columnState.activeColumnKeys.filter(key =>
          COMPACT_COLUMNS.has(key),
        )
      : columnState.activeColumnKeys;
    return keys
      .map(key => allColumns[key])
      .filter((column): column is TableColumn<ExitRow> => column != null);
  }, [allColumns, columnState.activeColumnKeys, isCompactSurface]);

  const active = rows.find(row => row.id === activeId) ?? null;
  const activeSlot = active == null ? undefined : slotByName.get(active.slot);
  // Rotate is the slot's published decision. The exit contributes only its own
  // lease state: a held exit cannot be replaced. `live` is an exit property,
  // not a slot action, so the machine's action list knows nothing about it and
  // this override deliberately stays here.
  const publishedRotate =
    activeSlot?.actions.find(action => action.action === "rotate") ?? null;
  const activeAction =
    active === null || publishedRotate === null
      ? null
      : active.live
        ? publishedRotate
        : { ...publishedRotate, enabled: false, reason: "exit is not leasable" };
  const rotatingThisExit =
    rotateRequest.isPending && active !== null && confirmId === active.id;

  const hasFilters =
    slotFilter !== ALL || countryFilter !== ALL || query.trim() !== "";
  const leaseErrors = leaseErrorCount(snapshot.counts.leaseErrors);
  const rotateError =
    rotateRequest.serverId === null
      ? requestErrorText(rotateRequest.state)
      : null;
  const clearFilters = () => {
    setSlotFilter(ALL);
    setCountryFilter(ALL);
    setQuery("");
  };

  const slotChoices = [
    { value: ALL, label: "All slots" },
    ...slotOptions.map(slot => ({ value: slot, label: slot })),
  ];
  const countryChoices = [
    { value: ALL, label: "All countries" },
    ...countryOptions.countries.map(country => ({
      value: country,
      label: country,
    })),
    ...(countryOptions.hasUnknown
      ? [{ value: UNKNOWN_COUNTRY, label: "Unknown country" }]
      : []),
  ];

  const filterBar = (
    <HStack gap={3} vAlign="center" wrap="wrap">
      <TextInput
        label="Search exits"
        isLabelHidden
        placeholder="Address, slot or city"
        size="sm"
        width={260}
        hasClear
        startIcon={MagnifyingGlassIcon}
        value={query}
        onChange={handleSearchChange}
        data-testid="exit-search"
      />
      <Selector
        label="Slot filter"
        isLabelHidden
        placeholder="All slots"
        size="sm"
        hasClear
        controlXstyle={
          slotFilter !== ALL ? styles.filterFill : undefined
        }
        options={slotChoices}
        value={slotFilter === ALL ? null : slotFilter}
        renderValue={option =>
          option.value === ALL
            ? "All slots"
            : `Slot is ${option.label ?? option.value}`
        }
        onChange={next => setSlotFilter(next ?? ALL)}
        data-testid="exit-slot-filter"
      />
      <Selector
        label="Country filter"
        isLabelHidden
        placeholder="All countries"
        size="sm"
        hasClear
        controlXstyle={
          countryFilter !== ALL ? styles.filterFill : undefined
        }
        options={countryChoices}
        value={countryFilter === ALL ? null : countryFilter}
        renderValue={option =>
          option.value === ALL
            ? "All countries"
            : `Country is ${option.label ?? option.value}`
        }
        onChange={next => setCountryFilter(next ?? ALL)}
        data-testid="exit-country-filter"
      />
      <Text type="supporting" color="secondary" data-testid="exit-count">
        {hasFilters
          ? `${filtered.length} of ${rows.length} ${rows.length === 1 ? "exit" : "exits"}`
          : `${rows.length} ${rows.length === 1 ? "exit" : "exits"}`}
      </Text>
      <HStack gap={1} vAlign="center">
        <Text type="supporting" color="secondary">
          Leased
        </Text>
        <Text
          type="supporting"
          weight="semibold"
          hasTabularNumbers
          data-testid="totals-leased">
          {snapshot.counts.leased}
        </Text>
      </HStack>
      {leaseErrors === null ? null : (
        <HStack gap={1} vAlign="center">
          <Text type="supporting" color="secondary">
            Lease errors
          </Text>
          <Text
            type="supporting"
            weight="semibold"
            hasTabularNumbers
            data-testid="totals-lease-errors">
            {leaseErrors}
          </Text>
        </HStack>
      )}
    </HStack>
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
        {columnOptions.map(option => (
          <CheckboxListItem
            key={option.key}
            value={option.key}
            label={option.label}
            isDisabled={option.isAlwaysVisible === true}
            data-testid={`exit-column-${option.key}`}
          />
        ))}
      </CheckboxList>
      <Button
        label="Reset to default"
        variant="secondary"
        size="sm"
        onClick={() => columnState.resetToDefault()}
        data-testid="exit-columns-reset"
      />
    </VStack>
  );

  const detailBody = active == null ? null : (
    <VStack gap={0} xstyle={styles.detailPanel}>
      <Section
        variant="transparent"
        padding={4}
        paddingBlockStart={isCompactSurface ? 0 : 4}>
        <VStack gap={4}>
          <HStack gap={2}>
            <StackItem size="fill">
              <VStack gap={2}>
                <HStack gap={2} vAlign="center">
                  <Badge
                    variant={active.verified ? "green" : "red"}
                    label={active.verified ? "Verified" : "Unverified"}
                  />
                  <StatusDot
                    variant={active.live ? "success" : "neutral"}
                    label={active.live ? "leasable" : "held"}
                  />
                  <Text type="supporting" color="secondary">
                    {active.slot}
                  </Text>
                </HStack>
                <Heading level={2}>{active.address}</Heading>
              </VStack>
            </StackItem>
            <IconButton
              label="Close details"
              variant="ghost"
              size="sm"
              icon={<Icon icon={XMarkIcon} size="sm" />}
              onClick={() => setActiveId(null)}
              data-testid="inspector-close"
            />
          </HStack>

          {activeAction === null ? null : (
            <VStack gap={1}>
              <Button
                label={
                  rotatingThisExit
                    ? actionProgressLabel("rotate")
                    : activeAction.label
                }
                size="sm"
                variant="primary"
                width="100%"
                isLoading={rotatingThisExit}
                isDisabled={!activeAction.enabled}
                tooltip={activeAction.reason ?? undefined}
                onClick={() => openRotate(active)}
                data-testid={`rotate-${active.ip}`}
              />
              <Text type="supporting" color="secondary">
                {`This spends one change from ${active.slot}'s bucket.`}
              </Text>
              {!activeAction.enabled && activeAction.reason !== null ? (
                <Text type="supporting" color="secondary">
                  {`${activeAction.label}: ${activeAction.reason}`}
                </Text>
              ) : null}
            </VStack>
          )}
        </VStack>
      </Section>

      <Divider />

      <Section variant="transparent" padding={4}>
        <MetadataList
          columns="single"
          label={{ position: "start", width: 104 }}>
          <MetadataListItem label="Address">
            <Text type="body" hasTabularNumbers>
              {active.address}
            </Text>
          </MetadataListItem>
          <MetadataListItem label="Source">
            <HStack gap={1.5} vAlign="center" wrap="wrap" data-testid="exit-inspector-source">
              <Token
                label={active.sourceLabel}
                size="sm"
                color={active.source === "p2p-residential" ? "blue" : "gray"}
              />
              {active.sourceFeed === null ? null : (
                <Text type="body" color="secondary" data-testid="exit-inspector-feed">
                  {active.sourceFeed}
                </Text>
              )}
            </HStack>
          </MetadataListItem>
          <MetadataListItem label="Role">
            <Text type="body" color={active.depth === null ? "secondary" : undefined}>
              {roleLabel(active.depth)}
            </Text>
          </MetadataListItem>
          <MetadataListItem label="Relay host">
            <Text
              type="body"
              hasTabularNumbers
              color={active.relayHost === null ? "secondary" : undefined}>
              {active.relayHost ?? DASH}
            </Text>
          </MetadataListItem>
          <MetadataListItem label="Slot">
            <Text type="body">{active.slot}</Text>
          </MetadataListItem>
          <MetadataListItem label="City">
            <Text type="body" color={active.city === DASH ? "secondary" : undefined}>
              {active.city}
            </Text>
          </MetadataListItem>
          <MetadataListItem label="Relay">
            <Text
              type="body"
              color={active.rawCountry === null ? "secondary" : undefined}>
              {active.country}
            </Text>
          </MetadataListItem>
          <MetadataListItem label="Requested">
            <Text
              type="body"
              color={active.requestedCountry === null ? "secondary" : undefined}>
              {active.requestedCountry ?? DASH}
            </Text>
          </MetadataListItem>
          <MetadataListItem label="Registry">
            <Text
              type="body"
              color={active.registryCountry === null ? "secondary" : undefined}>
              {active.registryCountry ?? DASH}
            </Text>
          </MetadataListItem>
          <MetadataListItem label="Probed">
            <Text
              type="body"
              color={active.rawProbedCountry === null ? "secondary" : undefined}>
              {active.probedCountry}
            </Text>
          </MetadataListItem>
          <MetadataListItem label="Last probe">
            {active.lastProbeAt === null ? (
              <Text type="body" color="secondary">
                Never
              </Text>
            ) : (
              <Timestamp
                value={Math.floor(active.lastProbeAt / 1_000)}
                format="date_time"
              />
            )}
          </MetadataListItem>
          <MetadataListItem label="Verified">
            <HStack gap={2} vAlign="center">
              <StatusDot
                variant={active.verified ? "success" : "warning"}
                label={active.verified ? "verified" : "unverified"}
                tooltip={active.probeTooltip}
              />
              <Text type="body">
                {active.verified ? "Verified" : "Unverified"}
              </Text>
            </HStack>
          </MetadataListItem>
          {active.verified ? null : (
            <MetadataListItem label="Probe failure">
              <Text type="body" color="secondary">
                {active.probeFailure ??
                  (active.probeOk === true
                    ? "probe evidence is stale"
                    : "no passing probe on record")}
              </Text>
            </MetadataListItem>
          )}
          <MetadataListItem label="Age">
            <Text type="body" hasTabularNumbers>
              {active.age}
            </Text>
          </MetadataListItem>
          <MetadataListItem label="Status">
            <HStack gap={2} vAlign="center">
              <StatusDot
                variant={active.live ? "success" : "neutral"}
                label={active.live ? "leasable" : "held"}
              />
              <Text type="body">{active.live ? "leasable" : "held"}</Text>
            </HStack>
          </MetadataListItem>
          <MetadataListItem label="Lease">
            <HStack gap={2} vAlign="center">
              <StatusDot
                variant={active.leaseLabel === null ? "neutral" : "success"}
                label={active.leaseLabel === null ? "unleased" : "leased"}
              />
              <Text
                type="body"
                color={active.leaseLabel === null ? "secondary" : undefined}>
                {active.leaseLabel ?? "Unleased"}
              </Text>
            </HStack>
          </MetadataListItem>
        </MetadataList>
      </Section>
    </VStack>
  );

  const detailPanel =
    detailBody == null ? undefined : (
      <>
        {/* The panel owns the separator, so the handle stays divider-less. */}
        <ResizeHandle
          resizable={detailWidth.props}
          isReversed
          isAlwaysVisible={false}
          label="Resize exit details"
          data-testid="exit-inspector-handle"
        />
        <LayoutPanel
          resizable={detailWidth.props}
          hasDivider
          padding={0}
          role="complementary"
          label="Exit details"
          data-testid="exit-inspector">
          {detailBody}
        </LayoutPanel>
      </>
    );

  const detailSheet =
    detailBody == null || !isCompactSurface ? null : (
      <BottomSheet
        isOpen={isCompactSurface}
        onOpenChange={open => !open && setActiveId(null)}
        label="Exit details"
        height="tall"
        padding={0}>
        {detailBody}
      </BottomSheet>
    );

  return (
    <>
      <Layout
        height="fill"
        padding={0}
        xstyle={styles.pageShell}
        end={isCompactSurface ? undefined : detailPanel}
        header={
          <LayoutHeader hasDivider label="Exit filters and table actions">
            <Section variant="transparent" padding={4}>
              <VStack gap={4}>
                <HStack gap={3} vAlign="center" wrap="wrap">
                  <StackItem size="fill">
                    <Heading level={1}>Exits</Heading>
                  </StackItem>
                </HStack>

                <HStack gap={3} vAlign="center" wrap="wrap">
                  <StackItem size="fill">{filterBar}</StackItem>
                  <HStack gap={3} vAlign="center">
                    <Popover
                      placement="below"
                      alignment="end"
                      width={320}
                      label="View options"
                      content={viewOptions}>
                      <Button
                        label="View options"
                        variant="ghost"
                        size="sm"
                        endContent={<Icon icon={ChevronDownIcon} size="sm" />}
                        data-testid="exit-view-options"
                      />
                    </Popover>
                  </HStack>
                </HStack>

                {latestRotate !== null ||
                rotateRequest.isPending ||
                rotateError !== null ? (
                  <Text
                    type="supporting"
                    color="secondary"
                    data-testid="rotate-status">
                    {rotateError !== null
                      ? rotateError
                      : latestRotate === null
                        ? requestProgressText("rotate")
                        : `Rotate ${latestRotate.arg ?? "exit"}: ${commandStatusText(latestRotate)}`}
                  </Text>
                ) : null}
              </VStack>
            </Section>
          </LayoutHeader>
        }
        content={
          // The template's 16px gutter is deliberate: the table bleeds to the
          // edges and re-applies this inset to its first and last cells.
          <LayoutContent padding={4} label="Exits">
            {rows.length === 0 ? (
              <EmptyState
                icon={<Icon icon={ServerStackIcon} size="lg" />}
                title="No exits yet"
                description="Start a slot so it registers an exit here."
                data-testid="exits-empty"
              />
            ) : filtered.length === 0 ? (
              <EmptyState
                icon={<Icon icon={MagnifyingGlassIcon} size="lg" />}
                title="No exits match these filters"
                description="Clear a filter to see the rest of the inventory."
                actions={
                  <Button
                    label="Clear filters"
                    variant="primary"
                    onClick={clearFilters}
                    data-testid="clear-exit-filters"
                  />
                }
                data-testid="exits-empty"
              />
            ) : (
              <Table<ExitRow>
                aria-label="Exits"
                data={sortedData}
                columns={columns}
                idKey="id"
                density={density}
                dividers="rows"
                hasHover
                textOverflow="wrap"
                plugins={plugins}
                rowCount={sortedData.length}
              />
            )}
          </LayoutContent>
        }
      />

      {detailSheet}

      {confirmExit !== undefined ? (
        <AlertDialog
          isOpen
          onOpenChange={isOpen => {
            if (!isOpen) {
              if (rotateRequest.isPending) return;
              setConfirmId(null);
              rotateRequest.reset();
            }
          }}
          title={`Rotate ${exitAddress(confirmExit)}?`}
          description={`The old exit is released and a fresh address is leased. This spends one change from ${confirmExit.slot}'s bucket.`}
          actionLabel="Rotate exit"
          actionVariant="destructive"
          isActionLoading={rotateRequest.isPending}
          onAction={() => void confirmRotate()}
          data-testid="confirm-rotate"
        />
      ) : null}
    </>
  );
}
