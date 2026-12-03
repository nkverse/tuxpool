// Copyright (c) Meta Platforms, Inc. and affiliates.

import { Card } from "@astryxdesign/core/Card";
import { Grid } from "@astryxdesign/core/Grid";
import { VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";

import type { PoolTotals as Totals } from "./totals";

/** The pool-wide counts shown above the destinations. */
export function PoolTotals({ totals }: { totals: Totals }) {
  const items = [
    { label: "Exits", value: totals.exits, testId: "totals-exits" },
    { label: "Unique IPs", value: totals.uniqueIps, testId: "totals-unique-ips" },
    { label: "Leasable", value: totals.leasable, testId: "totals-leasable" },
    {
      label: "Connected slots",
      value: totals.connectedSlots,
      testId: "totals-connected-slots",
    },
    {
      label: "Changes spent",
      value: totals.changesSpent,
      testId: "totals-changes-spent",
    },
    {
      label: "Allowance left",
      // `null` means no connected slot is metered; say so, do not show a 0.
      value: totals.allowanceLeft ?? "unmetered",
      testId: "totals-allowance-left",
    },
    {
      label: "Duplicates removed",
      value: totals.duplicatesRemoved,
      testId: "totals-duplicates-removed",
    },
  ];

  return (
    <Grid columns={{ minWidth: 150, max: 7, repeat: "fit" }} gap={3}>
      {items.map(item => (
        <Card key={item.label}>
          <VStack gap={1}>
            <Text type="label" color="secondary">
              {item.label}
            </Text>
            <Text
              size="2xl"
              weight="semibold"
              hasTabularNumbers={typeof item.value === "number"}
              data-testid={item.testId}>
              {String(item.value)}
            </Text>
          </VStack>
        </Card>
      ))}
    </Grid>
  );
}
