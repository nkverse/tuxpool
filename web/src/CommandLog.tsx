// Copyright (c) Meta Platforms, Inc. and affiliates.

import type { ReactNode } from "react";

import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { useMediaQuery } from "@astryxdesign/core/hooks";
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
import { COMPACT_SURFACE_QUERY } from "./table-view.ts";
import type { PoolSnapshot } from "@tuxpool/protocol";

export interface CommandLogProps {
  /** The current live snapshot; every socket message replaces it. */
  snapshot: PoolSnapshot;
  /** Takes the operator to Slots from the empty state. */
  onOpenSlots?: () => void;
  /** The shell's stale-feed banner, placed above the page heading. */
  staleBanner?: ReactNode;
}

/**
 * The command log the operator reconstructs their actions from. It renders the
 * snapshot's bounded list exactly as ordered (newest last) and never polls or
 * invents a row; a status is always the server's own word plus a dot, so the
 * four states differ without colour alone.
 */
export function CommandLog({
  snapshot,
  onOpenSlots,
  staleBanner,
}: CommandLogProps) {
  const isCompactSurface = useMediaQuery(COMPACT_SURFACE_QUERY);
  const rows = commandRowModels(snapshot.commands);
  const countLabel =
    rows.length === 0
      ? "No commands"
      : `${rows.length} ${rows.length === 1 ? "command" : "commands"}`;

  return (
    <Layout
      height="fill"
      padding={0}
      contentWidth={960}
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
        <LayoutContent padding={4} label="Commands">
          {rows.length === 0 ? (
            <EmptyState
              title="No commands yet"
              description="Issued commands appear here with their delivery status and the runner's result."
              actions={
                onOpenSlots ? (
                  <Button
                    label="Open Slots"
                    variant="secondary"
                    onClick={onOpenSlots}
                    data-testid="open-slots-empty"
                  />
                ) : undefined
              }
              data-testid="commands-empty"
            />
          ) : (
            <CommandTimeline
              rows={rows}
              hasSlot
              hasTestIds
              isCompact={isCompactSurface}
            />
          )}
        </LayoutContent>
      }
    />
  );
}
