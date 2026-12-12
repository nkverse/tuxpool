import { List, ListItem } from "@astryxdesign/core/List";
import { HStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { Timestamp } from "@astryxdesign/core/Timestamp";

import type { CommandRowModel } from "./command-log-model.ts";

export interface CommandTimelineProps {
  /** In snapshot order (newest last); the caller never re-sorts. */
  rows: CommandRowModel[];
  /** Show the slot beside the action. The slot inspector already names it. */
  hasSlot?: boolean;
  /** The miniature used inside a slot inspector. */
  isCompact?: boolean;
  /**
   * The Commands destination owns the browser acceptance ids. The inspector
   * renders the same text without duplicating them into the docked panel.
   */
  hasTestIds?: boolean;
}

export function CommandTimeline({
  rows,
  hasSlot = false,
  isCompact = false,
  hasTestIds = false,
}: CommandTimelineProps) {
  return (
    <List hasDividers density={isCompact ? "compact" : "balanced"}>
      {rows.map(row => (
        <ListItem
          key={row.id}
          itemKey={row.id}
          data-testid={hasTestIds ? "command-row" : undefined}
          startContent={
            <StatusDot
              variant={row.statusTone}
              label={row.statusDescription}
              isPulsing={
                row.statusLabel === "queued" || row.statusLabel === "delivered"
              }
            />
          }
          label={
            <HStack gap={2} vAlign="center" wrap="wrap">
              <Text weight="semibold">{row.actionLabel}</Text>
              {hasSlot ? (
                <Text color="secondary">{row.slotLabel}</Text>
              ) : null}
            </HStack>
          }
          description={
            <Text
              type="supporting"
              color={row.hasResult ? undefined : "secondary"}
              maxLines={isCompact ? 2 : undefined}
              data-testid={hasTestIds ? "command-result" : undefined}>
              {row.resultLabel}
            </Text>
          }
          endContent={
            <HStack gap={3} vAlign="center" wrap="wrap">
              {Number.isFinite(row.issuedAt) ? (
                <Timestamp
                  value={Math.floor(row.issuedAt / 1000)}
                  format="date_time"
                  color="secondary"
                />
              ) : (
                <Text type="supporting" color="secondary">
                  —
                </Text>
              )}
              <Text type="supporting" color="secondary">
                {row.issuerLabel}
              </Text>
              <Text
                type="supporting"
                weight="medium"
                data-testid={hasTestIds ? "command-status" : undefined}>
                {row.statusLabel}
              </Text>
            </HStack>
          }
        />
      ))}
    </List>
  );
}
