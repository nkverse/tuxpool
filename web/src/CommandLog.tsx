// Copyright (c) Meta Platforms, Inc. and affiliates.

import type { ReactNode } from "react";

import { EmptyState } from "@astryxdesign/core/EmptyState";
import {
  Layout,
  LayoutContent,
  LayoutHeader,
  Section,
} from "@astryxdesign/core/Layout";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Heading, Text } from "@astryxdesign/core/Text";

import { CommandTimeline } from "./CommandTimeline.tsx";
import { commandRowModels } from "./command-log-model.ts";
import type { PoolSnapshot } from "@tuxpool/protocol";

export interface CommandLogProps {
  /** The current live snapshot; every socket message replaces it. */
  snapshot: PoolSnapshot;
  /** The shell's stale-feed banner, placed above the page heading. */
  staleBanner?: ReactNode;
}

/**
 * The command log the operator reconstructs their actions from. It renders the
 * snapshot's bounded list exactly as ordered (newest last) and never polls or
 * invents a row; a status is always the server's own word plus a dot, so the
 * four states differ without colour alone.
 */
export function CommandLog({ snapshot, staleBanner }: CommandLogProps) {
  const rows = commandRowModels(snapshot.commands);
  const countLabel =
    rows.length === 0
      ? "No commands"
      : `${rows.length} ${rows.length === 1 ? "command" : "commands"}`;

  return (
    <Layout
      height="fill"
      padding={0}
      header={
        <LayoutHeader hasDivider label="Commands">
          <Section variant="transparent" padding={4}>
            <VStack gap={4}>
              <HStack gap={3} vAlign="center" wrap="wrap">
                <Heading level={1}>Commands</Heading>
                <Text type="supporting" color="secondary">
                  {countLabel}
                </Text>
              </HStack>

              {staleBanner}
            </VStack>
          </Section>
        </LayoutHeader>
      }
      content={
        <LayoutContent padding={4}>
          {rows.length === 0 ? (
            <EmptyState
              isCompact
              title="No commands yet"
              description="Issued commands appear here with their delivery status and the runner's result. Use the Start, Stop, Drain or Rotate actions on a slot."
              data-testid="commands-empty"
            />
          ) : (
            <CommandTimeline rows={rows} hasSlot hasTestIds />
          )}
        </LayoutContent>
      }
    />
  );
}
