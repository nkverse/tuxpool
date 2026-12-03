// Copyright (c) Meta Platforms, Inc. and affiliates.

import { Card } from "@astryxdesign/core/Card";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import {
  Layout,
  LayoutContent,
  Section,
  StackItem,
} from "@astryxdesign/core/Layout";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Heading, Text } from "@astryxdesign/core/Text";

import { commandRowModels } from "./command-log-model.ts";
import type { PoolSnapshot } from "./protocol.ts";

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
  const rows = commandRowModels(snapshot.commands);

  return (
    <Layout
      height="fill"
      contentWidth={1000}
      content={
        <LayoutContent padding={6}>
          <Section>
            <VStack gap={4}>
              <HStack vAlign="center">
                <StackItem size="fill">
                  <Heading level={2} accessibilityLevel={1}>
                    Commands
                  </Heading>
                </StackItem>
              </HStack>

              {rows.length === 0 ? (
                <EmptyState
                  isCompact
                  title="No commands yet"
                  description="Issued commands appear here with their delivery status and the runner's result. Use the Start, Stop, Drain or Rotate actions on a slot."
                  data-testid="commands-empty"
                />
              ) : (
                <VStack gap={4}>
                  {rows.map(row => (
                    <VStack key={row.id} gap={2} data-testid="command-row">
                      <HStack gap={3} vAlign="start">
                        <StatusDot
                          variant={row.statusTone}
                          label={row.statusDescription}
                        />
                        <StackItem size="fill">
                          <VStack gap={2}>
                            <Card variant="muted" padding={3}>
                              <VStack gap={1}>
                                <HStack gap={2} vAlign="center">
                                  <Text type="body" weight="bold">
                                    {row.actionLabel}
                                  </Text>
                                  <Text
                                    type="body"
                                    color="secondary"
                                    hasTabularNumbers
                                  >
                                    {row.slotLabel}
                                  </Text>
                                </HStack>
                                <Text
                                  type="body"
                                  color={row.hasResult ? undefined : "secondary"}
                                  data-testid="command-result"
                                >
                                  {row.resultLabel}
                                </Text>
                              </VStack>
                            </Card>
                            <HStack gap={3} vAlign="center">
                              <Text
                                type="supporting"
                                color="secondary"
                                hasTabularNumbers
                              >
                                {row.timeLabel}
                              </Text>
                              <Text type="supporting" color="secondary">
                                {row.issuerLabel}
                              </Text>
                              <Text
                                type="supporting"
                                weight="medium"
                                data-testid="command-status"
                              >
                                {row.statusLabel}
                              </Text>
                            </HStack>
                          </VStack>
                        </StackItem>
                      </HStack>
                    </VStack>
                  ))}
                </VStack>
              )}
            </VStack>
          </Section>
        </LayoutContent>
      }
    />
  );
}
