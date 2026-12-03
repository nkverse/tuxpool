// Copyright (c) Meta Platforms, Inc. and affiliates.

import type { ReactNode } from "react";

import { EmptyState } from "@astryxdesign/core/EmptyState";
import {
  Layout,
  LayoutContent,
  Section,
  StackItem,
} from "@astryxdesign/core/Layout";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Heading } from "@astryxdesign/core/Text";

import { CommandTimeline } from "./CommandTimeline.tsx";
import { commandRowModels } from "./command-log-model.ts";
import type { PoolSnapshot } from "./protocol.ts";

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

  return (
    <Layout
      height="fill"
      contentWidth={1000}
      content={
        <LayoutContent padding={6}>
          <Section>
            <VStack gap={4}>
              {staleBanner}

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
                <CommandTimeline rows={rows} hasSlot hasTestIds />
              )}
            </VStack>
          </Section>
        </LayoutContent>
      }
    />
  );
}
