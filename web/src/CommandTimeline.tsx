import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
import { Divider } from "@astryxdesign/core/Divider";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";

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

/**
 * The timeline template anchors every entry on a fixed leading column. The
 * avatar there carries identity; a command entry carries delivery status, so
 * the marker is the same muted square with the status dot centred in it and
 * the entry's content beginning at the same left edge. The muted card sits on
 * one unbroken rail: each entry but the last grows a subtle divider below its
 * marker to the row's bottom edge, and the next marker starts the line again.
 */
function CommandMarkerColumn({
  row,
  isCompact,
  hasRail,
  hasTestIds,
}: {
  row: CommandRowModel;
  isCompact: boolean;
  hasRail: boolean;
  hasTestIds: boolean;
}) {
  const size = isCompact ? 28 : 40;
  return (
    <VStack width={size} hAlign="center" gap={0}>
      <Card variant="muted" padding={0} width={size} height={size}>
        <Center width="100%" height="100%">
          <StatusDot variant={row.statusTone} label={row.statusDescription} />
        </Center>
      </Card>
      {hasRail ? (
        <StackItem size="fill">
          <Divider
            orientation="vertical"
            variant="subtle"
            data-testid={hasTestIds ? "command-rail" : undefined}
          />
        </StackItem>
      ) : null}
    </VStack>
  );
}

/**
 * One command entry, in the template's timeline style. The full variant is the
 * Commands destination; the compact variant is the same entry in miniature
 * inside a slot's inspector. Both keep the status marker, the server's status
 * word, the time, the action and the runner's result.
 */
export function CommandTimeline({
  rows,
  hasSlot = false,
  isCompact = false,
  hasTestIds = false,
}: CommandTimelineProps) {
  return (
    <VStack gap={0}>
      {rows.map((row, index) => {
        const isLast = index === rows.length - 1;
        return isCompact ? (
          <HStack
            key={row.id}
            gap={3}
            vAlign="stretch"
            data-testid={hasTestIds ? "command-row" : undefined}>
            <CommandMarkerColumn
              row={row}
              isCompact
              hasRail={!isLast}
              hasTestIds={hasTestIds}
            />
            <StackItem size="fill">
              <HStack gap={3} vAlign="start" paddingBlock={1.5}>
                <Text type="supporting" color="secondary" hasTabularNumbers>
                  {row.timeLabel}
                </Text>
                <StackItem size="fill">
                  <VStack gap={1}>
                    <HStack gap={2} vAlign="center">
                      <Text weight="medium">{row.actionLabel}</Text>
                      {hasSlot ? (
                        <Text type="supporting" color="secondary">
                          {row.slotLabel}
                        </Text>
                      ) : null}
                      <Text
                        type="supporting"
                        color="secondary"
                        data-testid={
                          hasTestIds ? "command-status" : undefined
                        }>
                        {row.statusLabel}
                      </Text>
                    </HStack>
                    <Text
                      type="supporting"
                      color={row.hasResult ? undefined : "secondary"}
                      maxLines={2}
                      data-testid={
                        hasTestIds ? "command-result" : undefined
                      }>
                      {row.resultLabel}
                    </Text>
                  </VStack>
                </StackItem>
              </HStack>
            </StackItem>
          </HStack>
        ) : (
          <HStack
            key={row.id}
            gap={3}
            vAlign="stretch"
            data-testid={hasTestIds ? "command-row" : undefined}>
            <CommandMarkerColumn
              row={row}
              isCompact={false}
              hasRail={!isLast}
              hasTestIds={hasTestIds}
            />
            <StackItem size="fill">
              <VStack gap={2} paddingBlock={2}>
                <Card variant="muted" padding={3}>
                  <VStack gap={1}>
                    <HStack gap={2} vAlign="center">
                      <Text type="body" weight="bold">
                        {row.actionLabel}
                      </Text>
                      {hasSlot ? (
                        <Text
                          type="body"
                          color="secondary"
                          hasTabularNumbers>
                          {row.slotLabel}
                        </Text>
                      ) : null}
                    </HStack>
                    <Text
                      type="body"
                      color={row.hasResult ? undefined : "secondary"}
                      data-testid={
                        hasTestIds ? "command-result" : undefined
                      }>
                      {row.resultLabel}
                    </Text>
                  </VStack>
                </Card>
                <HStack gap={3} vAlign="center">
                  <Text
                    type="supporting"
                    color="secondary"
                    hasTabularNumbers>
                    {row.timeLabel}
                  </Text>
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
              </VStack>
            </StackItem>
          </HStack>
        );
      })}
    </VStack>
  );
}
