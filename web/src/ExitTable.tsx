import type { HTMLAttributes } from "react";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Table, pixel, proportional } from "@astryxdesign/core/Table";
import type { TableColumn, TablePlugin } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";

import type { ExitRecord, PoolSnapshot } from "./protocol.ts";

const ALL = "all";
const UNKNOWN_COUNTRY = "unknown";

/** One row after the snapshot's raw exit has been made display-ready. */
type ExitRow = {
  id: string;
  address: string;
  city: string;
  country: string;
  rawCountry: string | null;
  slot: string;
  age: string;
  live: boolean;
};

/** `—` keeps a missing location visible without inventing a country. */
const DASH = "—";

function formatAge(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function rowFrom(exit: ExitRecord, now: number): ExitRow {
  const country = exit.country === "" ? null : exit.country;
  const city = exit.city === "" ? null : exit.city;
  return {
    id: `${exit.ip}:${exit.port}`,
    address: `${exit.ip}:${exit.port}`,
    city: city ?? DASH,
    country: country ?? DASH,
    rawCountry: country,
    slot: exit.slot,
    age: formatAge(now - exit.firstSeen),
    live: exit.live,
  };
}

const columns: TableColumn<ExitRow>[] = [
  {
    key: "address",
    header: "Exit",
    width: proportional(2, { minWidth: 190 }),
    renderCell: row => <Text hasTabularNumbers>{row.address}</Text>,
  },
  {
    key: "city",
    header: "City",
    width: proportional(1, { minWidth: 120 }),
    renderCell: row => (
      <Text color={row.city === DASH ? "secondary" : undefined}>{row.city}</Text>
    ),
  },
  {
    key: "country",
    header: "Country",
    width: pixel(96),
    renderCell: row => (
      <Text color={row.country === DASH ? "secondary" : undefined}>
        {row.country}
      </Text>
    ),
  },
  { key: "slot", header: "Slot", width: pixel(110) },
  {
    key: "age",
    header: "First seen",
    width: proportional(1, { minWidth: 100 }),
    align: "end",
    renderCell: row => <Text hasTabularNumbers>{row.age}</Text>,
  },
  {
    key: "live",
    header: "Status",
    width: pixel(120),
    renderCell: row => (
      <Text weight="medium" color={row.live ? undefined : "secondary"}>
        {row.live ? "leasable" : "held"}
      </Text>
    ),
  },
];

/**
 * Rows are entities, not controls: this only adds the stable `data-testid` the
 * browser scenario uses to address a row by address.
 */
const rowTestId: TablePlugin<ExitRow> = {
  rowModel: "flat",
  transformBodyRow: (props, row) => ({
    ...props,
    htmlProps: {
      ...props.htmlProps,
      ...({
        "data-testid": `exit-row-${row.address}`,
      } as HTMLAttributes<HTMLTableRowElement>),
    },
  }),
};

const plugins: Record<string, TablePlugin<ExitRow>> = { rowTestId };

export interface ExitTableProps {
  /** The current live snapshot; every socket message replaces it. */
  snapshot: PoolSnapshot;
}

/**
 * The exit inventory: a dense table narrowed by a slot filter and a country
 * filter that combine. No polling — the caller passes the live snapshot, and
 * the options are rebuilt from it so they track the pool as it changes.
 */
export function ExitTable({ snapshot }: ExitTableProps) {
  const [slotFilter, setSlotFilter] = useState<string>(ALL);
  const [countryFilter, setCountryFilter] = useState<string>(ALL);

  const rows = useMemo(
    () =>
      snapshot.exits
        .map(exit => rowFrom(exit, snapshot.now))
        .sort(
          (a, b) =>
            a.slot.localeCompare(b.slot) || a.address.localeCompare(b.address),
        ),
    [snapshot.exits, snapshot.now],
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

  const filtered = rows.filter(row => {
    if (slotFilter !== ALL && row.slot !== slotFilter) return false;
    if (countryFilter === ALL) return true;
    if (countryFilter === UNKNOWN_COUNTRY) return row.rawCountry === null;
    return row.rawCountry === countryFilter;
  });

  const hasFilters = slotFilter !== ALL || countryFilter !== ALL;
  const clearFilters = () => {
    setSlotFilter(ALL);
    setCountryFilter(ALL);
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

  return (
    <VStack gap={3} width="100%">
      <HStack gap={3} vAlign="end" wrap="wrap">
        <Selector
          label="Slot"
          size="sm"
          width={200}
          value={slotFilter}
          onChange={setSlotFilter}
          options={slotChoices}
          data-testid="exit-slot-filter"
        />
        <Selector
          label="Country"
          size="sm"
          width={200}
          value={countryFilter}
          onChange={setCountryFilter}
          options={countryChoices}
          data-testid="exit-country-filter"
        />
        <Text
          type="supporting"
          color="secondary"
          data-testid="exit-count">
          {hasFilters
            ? `${filtered.length} of ${rows.length} exits`
            : `${rows.length} exits`}
        </Text>
      </HStack>

      {rows.length === 0 ? (
        <EmptyState
          title="No exits yet"
          description="Exits appear here as slots register them."
          data-testid="exits-empty"
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No exits match these filters"
          description="Clear a filter to see the rest of the inventory."
          actions={
            <Button
              label="Clear filters"
              variant="secondary"
              onClick={clearFilters}
              data-testid="clear-exit-filters"
            />
          }
          data-testid="exits-empty"
        />
      ) : (
        <Table
          aria-label="Exits"
          data={filtered}
          columns={columns}
          idKey="id"
          density="compact"
          dividers="rows"
          textOverflow="truncate"
          plugins={plugins}
        />
      )}
    </VStack>
  );
}

export default ExitTable;
