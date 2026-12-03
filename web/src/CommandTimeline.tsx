import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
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
 * the marker is the same 40px muted square with the status dot centred in it
 * and the entry's content beginning at the same left edge.
 */
function CommandMarker({
  tone,
  description,
  isCompact,
}: {
  tone: CommandRowModel["statusTone"];
  description: string;
  isCompact: boolean;
}) {
  const size = isCompact ? 28 : 40;
  return (
    <Card variant="muted" padding={0} width={size} height={size}>
      <Center width="100%" height="100%">
        <StatusDot variant={tone} label={description} />
      </Center>
    </Card>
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
    <VStack gap={isCompact ? 3 : 4}>
      {rows.map(row =>
        isCompact ? (
          <HStack
            key={row.id}
            gap={3}
            vAlign="start"
            data-testid={hasTestIds ? "command-row" : undefined}>
            <CommandMarker
              tone={row.statusTone}
              description={row.statusDescription}
              isCompact
            />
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
                    data-testid={hasTestIds ? "command-status" : undefined}>
                    {row.statusLabel}
                  </Text>
                </HStack>
                <Text
                  type="supporting"
                  color={row.hasResult ? undefined : "secondary"}
                  maxLines={2}
                  data-testid={hasTestIds ? "command-result" : undefined}>
                  {row.resultLabel}
                </Text>
              </VStack>
            </StackItem>
          </HStack>
        ) : (
          <VStack
            key={row.id}
            gap={2}
            data-testid={hasTestIds ? "command-row" : undefined}>
            <HStack gap={3} vAlign="start">
              <CommandMarker
                tone={row.statusTone}
                description={row.statusDescription}
                isCompact={false}
              />
              <StackItem size="fill">
                <VStack gap={2}>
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
                      data-testid={
                        hasTestIds ? "command-status" : undefined
                      }>
                      {row.statusLabel}
                    </Text>
                  </HStack>
                </VStack>
              </StackItem>
            </HStack>
          </VStack>
        ),
      )}
    </VStack>
  );
}
