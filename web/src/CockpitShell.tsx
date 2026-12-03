// Copyright (c) Meta Platforms, Inc. and affiliates.

import { useState } from "react";

import { AppShell } from "@astryxdesign/core/AppShell";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { NavIcon } from "@astryxdesign/core/NavIcon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { Text } from "@astryxdesign/core/Text";
import { TopNav, TopNavHeading } from "@astryxdesign/core/TopNav";
import { ServerStackIcon } from "@heroicons/react/24/outline";

import { CommandsDestination } from "./CommandsDestination";
import { ConfigDestination } from "./ConfigDestination";
import { ExitsDestination } from "./ExitsDestination";
import { LoginScreen } from "./LoginScreen";
import { PoolTotals } from "./PoolTotals";
import { SlotsDestination } from "./SlotsDestination";
import type { FeedStatus } from "./feed";
import { deriveSlotRows } from "./slot-table-model.ts";
import { computeTotals } from "./totals";
import { useLiveFeed } from "./use-live-feed";

export type Phase = "checking" | "signedOut" | "signedIn";

/** In-memory views; there is deliberately no router and no history. */
type View = "slots" | "exits" | "commands" | "config";

const FEED_LABEL: Record<FeedStatus, string> = {
  connecting: "Connecting…",
  live: "Live",
  reconnecting: "Reconnecting…",
  offline: "Offline",
};

const FEED_DOT: Record<
  FeedStatus,
  "success" | "warning" | "error" | "neutral"
> = {
  connecting: "neutral",
  live: "success",
  reconnecting: "warning",
  offline: "error",
};

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

interface CockpitShellProps {
  phase: Phase;
  notice: string | null;
  isLoggingOut: boolean;
  onLogout: () => void;
  onSignedIn: () => void;
}

/** The page frame: top bar, session state and the destination switcher. */
export function CockpitShell({
  phase,
  notice,
  isLoggingOut,
  onLogout,
  onSignedIn,
}: CockpitShellProps) {
  return (
    <AppShell
      variant="surface"
      contentPadding={6}
      topNav={
        <TopNav
          label="Cockpit navigation"
          heading={
            <TopNavHeading
              heading="Tuxpool"
              logo={<NavIcon icon={<Icon icon={ServerStackIcon} size="sm" />} />}
            />
          }
          endContent={
            phase === "signedIn" ? (
              <HStack gap={3} vAlign="center" wrap="wrap">
                <HStack gap={1.5} vAlign="center">
                  <StatusDot variant="success" label="Signed in" />
                  <Text type="supporting">Signed in</Text>
                </HStack>
                <Button
                  label="Log out"
                  variant="ghost"
                  size="sm"
                  isLoading={isLoggingOut}
                  onClick={onLogout}
                  data-testid="logout"
                />
              </HStack>
            ) : null
          }
        />
      }>
      <VStack width="100%" height="100%" hAlign="center">
        {phase === "checking" ? (
          <Text type="supporting">Checking session…</Text>
        ) : phase === "signedIn" ? (
          <SignedInCockpit />
        ) : (
          <LoginScreen notice={notice} onSignedIn={onSignedIn} />
        )}
      </VStack>
    </AppShell>
  );
}

/**
 * The authenticated cockpit body: totals, one honest connection line and a
 * stale banner while the feed is down. The tables, controls and config editor
 * arrive in later tickets.
 */
function SignedInCockpit() {
  const { status, snapshot, lastSnapshotAt } = useLiveFeed();
  const totals = snapshot === null ? null : computeTotals(snapshot);
  // The table's rows are config plus runtime; the tab badge must say the same.
  const slotCount =
    snapshot === null
      ? 0
      : deriveSlotRows(snapshot.config.slots, snapshot.slots, snapshot.now).length;
  const isStale = status === "reconnecting" || status === "offline";
  const [view, setView] = useState<View>("slots");

  return (
    <VStack gap={4} width="100%" maxWidth={1100}>
      <VStack gap={2}>
        <Heading level={2}>Cockpit</Heading>
        <HStack gap={3} vAlign="center" wrap="wrap">
          <HStack gap={1.5} vAlign="center">
            <StatusDot
              variant={FEED_DOT[status]}
              label={`Live feed ${FEED_LABEL[status]}`}
              isPulsing={status === "connecting" || status === "reconnecting"}
            />
            <Text type="label" data-testid="feed-status">
              {FEED_LABEL[status]}
            </Text>
          </HStack>
          <Text
            type="supporting"
            color="secondary"
            data-testid="last-snapshot">
            {lastSnapshotAt === null
              ? "No snapshot yet"
              : `Last snapshot ${formatTime(lastSnapshotAt)}`}
          </Text>
        </HStack>
      </VStack>

      {isStale && (
        <Banner
          status={status === "offline" ? "error" : "warning"}
          title="Live feed is down"
          description={
            lastSnapshotAt === null
              ? "No snapshot has arrived yet. Reconnecting automatically."
              : `Showing the last snapshot from ${formatTime(
                  lastSnapshotAt,
                )}. Reconnecting automatically.`
          }
          container="section"
        />
      )}

      {totals === null || snapshot === null ? (
        <Text type="supporting">Waiting for the first snapshot…</Text>
      ) : (
        <>
          <PoolTotals totals={totals} />

          <TabList
            value={view}
            onChange={value => setView(value as View)}
            role="tablist"
            size="sm"
            hasDivider>
            <Tab
              value="slots"
              label="Slots"
              id="tab-slots"
              data-testid="tab-slots"
              panelId={view === "slots" ? "panel-slots" : undefined}
              endContent={<Badge label={slotCount} />}
            />
            <Tab
              value="exits"
              label="Exits"
              id="tab-exits"
              data-testid="tab-exits"
              panelId={view === "exits" ? "panel-exits" : undefined}
            />
            <Tab
              value="commands"
              label="Commands"
              id="tab-commands"
              data-testid="tab-commands"
              panelId={view === "commands" ? "panel-commands" : undefined}
            />
            <Tab
              value="config"
              label="Config"
              id="tab-config"
              data-testid="tab-config"
              panelId={view === "config" ? "panel-config" : undefined}
            />
          </TabList>

          {view === "slots" && (
            <SlotsDestination
              snapshot={snapshot}
              isFeedDown={isStale}
              onOpenConfig={() => setView("config")}
            />
          )}

          {view === "exits" && <ExitsDestination snapshot={snapshot} />}

          {view === "commands" && <CommandsDestination snapshot={snapshot} />}

          {view === "config" && <ConfigDestination snapshot={snapshot} />}
        </>
      )}
    </VStack>
  );
}
