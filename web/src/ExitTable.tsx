import type { HTMLAttributes } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Table, pixel, proportional } from "@astryxdesign/core/Table";
import type { TableColumn, TablePlugin } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { useAnnounce } from "@astryxdesign/core/hooks";

import { sendCommand } from "./commands.ts";
import type {
  CommandRecord,
  ExitRecord,
  PoolSnapshot,
  SlotView,
} from "./protocol.ts";
import { commandStatusText, rotateAction } from "./slot-controls-model.ts";

const ALL = "all";
const UNKNOWN_COUNTRY = "unknown";

/** One row after the snapshot's raw exit has been made display-ready. */
type ExitRow = {
  id: string;
  /** The rotate argument: the runner matches on IP, not IP:port. */
  ip: string;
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
    ip: exit.ip,
    address: `${exit.ip}:${exit.port}`,
    city: city ?? DASH,
    country: country ?? DASH,
    rawCountry: country,
    slot: exit.slot,
    age: formatAge(now - exit.firstSeen),
    live: exit.live,
  };
}

/**
 * The actions column is built per render because its enablement depends on the
 * live slot view, and its click closes over the current snapshot.
 */
function columnsFor(
  slotByName: Map<string, SlotView>,
  onRotate: (row: ExitRow) => void,
): TableColumn<ExitRow>[] {
  return [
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
    {
      key: "actions",
      header: "Actions",
      width: pixel(240),
      renderCell: row => {
        const slot = slotByName.get(row.slot);
        const action = rotateAction({
          connected: slot?.connected ?? false,
          live: row.live,
          allowance: slot?.allowance ?? null,
        });
        return (
          <VStack gap={0.5}>
            <Button
              label={action.label}
              size="sm"
              variant="secondary"
              isDisabled={!action.enabled}
              tooltip={action.reason ?? undefined}
              onClick={() => onRotate(row)}
              data-testid={`rotate-${row.ip}`}
            />
            {!action.enabled && action.reason !== null ? (
              <Text type="supporting" color="secondary">
                {`${action.label}: ${action.reason}`}
              </Text>
            ) : null}
          </VStack>
        );
      },
    },
  ];
}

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
  const [issued, setIssued] = useState<CommandRecord[]>([]);
  const [confirm, setConfirm] = useState<ExitRow | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [isRotating, setIsRotating] = useState(false);
  const announce = useAnnounce();
  const announced = useRef(new Map<string, string>());

  const slotByName = useMemo(() => {
    const map = new Map<string, SlotView>();
    for (const slot of snapshot.slots) map.set(slot.slot, slot);
    return map;
  }, [snapshot.slots]);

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

  // The snapshot's record for the same id replaces this tab's immediate reply.
  // A rotate that removes its row must still be able to report the ack, so the
  // latest issued command is shown above the table, not only in the row.
  const latestRotate = useMemo(() => {
    let latest: CommandRecord | null = null;
    for (const local of issued) {
      const resolved =
        snapshot.commands.find(command => command.id === local.id) ?? local;
      if (latest === null || resolved.issuedAt >= latest.issuedAt) {
        latest = resolved;
      }
    }
    return latest;
  }, [issued, snapshot.commands]);

  useEffect(() => {
    if (latestRotate === null) return;
    const key = `${latestRotate.status}|${latestRotate.result ?? ""}`;
    if (announced.current.get(latestRotate.id) === key) return;
    announced.current.set(latestRotate.id, key);
    announce(
      `Rotate ${latestRotate.arg ?? "exit"} ${commandStatusText(latestRotate)}`,
    );
  }, [latestRotate, announce]);

  function openRotate(row: ExitRow) {
    setDialogError(null);
    setConfirm(row);
  }

  async function confirmRotate() {
    if (confirm === null || isRotating) return;
    setIsRotating(true);
    setDialogError(null);
    const result = await sendCommand({
      action: "rotate",
      slot: confirm.slot,
      arg: confirm.ip,
    });
    setIsRotating(false);

    const record = result.record;
    if (record === null) {
      setDialogError(result.error);
      return;
    }
    setIssued(current => [...current, record]);
    // A failed result is the operator's answer, not something to hide behind a
    // closed dialog. Only a delivered/queued command dismisses the warning.
    if (record.status === "failed") {
      setDialogError(commandStatusText(record));
      return;
    }
    setConfirm(null);
  }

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

      {latestRotate !== null ? (
        <Text type="supporting" color="secondary" data-testid="rotate-status">
          {`Rotate ${latestRotate.arg ?? "exit"}: ${commandStatusText(latestRotate)}`}
        </Text>
      ) : null}

      {confirm !== null ? (
        <Dialog
          isOpen
          onOpenChange={isOpen => {
            if (!isOpen) {
              setConfirm(null);
              setDialogError(null);
            }
          }}
          width={440}
          purpose="form"
          padding={0}>
          <Layout
            header={
              <DialogHeader
                title={`Rotate ${confirm.address}?`}
                subtitle={`This spends one change from ${confirm.slot}'s bucket.`}
                onOpenChange={isOpen => {
                  if (!isOpen) {
                    setConfirm(null);
                    setDialogError(null);
                  }
                }}
              />
            }
            content={
              <LayoutContent>
                <VStack gap={2}>
                  <Text>
                    The old exit is released and a fresh address is leased. The
                    replacement appears as soon as the runner confirms.
                  </Text>
                  {dialogError !== null ? (
                    <Text type="supporting" data-testid="rotate-error">
                      {dialogError}
                    </Text>
                  ) : null}
                </VStack>
              </LayoutContent>
            }
            footer={
              <LayoutFooter>
                <HStack gap={2} hAlign="end">
                  <Button
                    label="Cancel"
                    variant="secondary"
                    onClick={() => {
                      setConfirm(null);
                      setDialogError(null);
                    }}
                  />
                  <Button
                    label="Rotate exit"
                    variant="primary"
                    isLoading={isRotating}
                    onClick={() => void confirmRotate()}
                    data-testid="confirm-rotate"
                  />
                </HStack>
              </LayoutFooter>
            }
          />
        </Dialog>
      ) : null}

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
          columns={columnsFor(slotByName, openRotate)}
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
