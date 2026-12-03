// Copyright (c) Meta Platforms, Inc. and affiliates.

import { useState } from "react";

import { AppShell } from "@astryxdesign/core/AppShell";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import {
  Layout,
  LayoutContent,
  LayoutHeader,
} from "@astryxdesign/core/Layout";
import { NavIcon } from "@astryxdesign/core/NavIcon";
import { Section } from "@astryxdesign/core/Section";
import {
  SideNav,
  SideNavHeading,
  SideNavItem,
  SideNavSection,
} from "@astryxdesign/core/SideNav";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { VisuallyHidden } from "@astryxdesign/core/VisuallyHidden";
import {
  ArrowRightStartOnRectangleIcon,
  ClockIcon,
  Cog6ToothIcon,
  CommandLineIcon,
  GlobeAltIcon,
  ServerStackIcon,
} from "@heroicons/react/24/outline";

import { CommandsDestination } from "./CommandsDestination";
import { ConfigDestination } from "./ConfigDestination";
import { ExitsDestination } from "./ExitsDestination";
import { LoginScreen } from "./LoginScreen";
import { SlotsDestination } from "./SlotsDestination";
import type { FeedStatus } from "./feed";
import { deriveSlotRows } from "./slot-table-model.ts";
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

/** The shell for the session screens that have no navigation rail. */
export function CockpitShell({
  phase,
  notice,
  isLoggingOut,
  onLogout,
  onSignedIn,
}: CockpitShellProps) {
  if (phase === "signedIn") {
    return <SignedInCockpit isLoggingOut={isLoggingOut} onLogout={onLogout} />;
  }

  return (
    <AppShell variant="surface" contentPadding={6}>
      <VStack width="100%" height="100%" hAlign="center">
        {phase === "checking" ? (
          <Text type="supporting">Checking session…</Text>
        ) : (
          <LoginScreen notice={notice} onSignedIn={onSignedIn} />
        )}
      </VStack>
    </AppShell>
  );
}

/** The session banner that shows whenever the live feed is not current. */
function StaleFeedBanner({
  status,
  lastSnapshotAt,
}: {
  status: FeedStatus;
  lastSnapshotAt: number | null;
}) {
  return (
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
  );
}

/** The authenticated cockpit inside the sidebar shell. */
function SignedInCockpit({
  isLoggingOut,
  onLogout,
}: {
  isLoggingOut: boolean;
  onLogout: () => void;
}) {
  const { status, snapshot, lastSnapshotAt } = useLiveFeed();
  // The table's rows are config plus runtime; the rail badge must say the same.
  const slotCount =
    snapshot === null
      ? 0
      : deriveSlotRows(snapshot.config.slots, snapshot.slots, snapshot.now).length;
  const isStale = status === "reconnecting" || status === "offline";
  const lastSnapshotText =
    lastSnapshotAt === null
      ? "No snapshot yet"
      : `Last snapshot ${formatTime(lastSnapshotAt)}`;
  const [view, setView] = useState<View>("slots");
  const [isRailCollapsed, setIsRailCollapsed] = useState(false);
  // Rotate is exit-scoped, so the slot inspector hands this slot to Exits.
  const [exitFocus, setExitFocus] = useState<string | null>(null);

  return (
    <AppShell
      contentPadding={0}
      sideNav={
        <SideNav
          aria-label="Cockpit navigation"
          collapsible={{
            isCollapsed: isRailCollapsed,
            onCollapsedChange: setIsRailCollapsed,
          }}
          resizable={{ defaultWidth: 300, minWidth: 220, maxWidth: 420 }}
          header={
            <SideNavHeading
              heading="Tuxpool"
              icon={<NavIcon icon={<Icon icon={ServerStackIcon} size="sm" />} />}
            />
          }
          footer={
            <SideNavSection title="Account" isHeaderHidden>
              {isRailCollapsed ? (
                <VStack gap={1} hAlign="center">
                  <Tooltip
                    placement="end"
                    content={
                      <Text type="supporting">
                        {`Live feed ${FEED_LABEL[status]} · ${lastSnapshotText}`}
                      </Text>
                    }>
                    <StatusDot
                      variant={FEED_DOT[status]}
                      label={`Live feed ${FEED_LABEL[status]}`}
                      isPulsing={
                        status === "connecting" || status === "reconnecting"
                      }
                    />
                  </Tooltip>
                  <VisuallyHidden>{`Live feed ${FEED_LABEL[status]}`}</VisuallyHidden>
                  <VisuallyHidden>{lastSnapshotText}</VisuallyHidden>
                  <Button
                    label="Log out"
                    icon={
                      <Icon icon={ArrowRightStartOnRectangleIcon} size="sm" />
                    }
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    isLoading={isLoggingOut}
                    onClick={onLogout}
                    data-testid="logout"
                  />
                </VStack>
              ) : (
                <VStack gap={2} padding={2}>
                  <HStack gap={1.5} vAlign="center">
                    <StatusDot
                      variant={FEED_DOT[status]}
                      label={`Live feed ${FEED_LABEL[status]}`}
                      isPulsing={
                        status === "connecting" || status === "reconnecting"
                      }
                    />
                    <Text type="label" data-testid="feed-status">
                      {FEED_LABEL[status]}
                    </Text>
                  </HStack>
                  <Text
                    type="supporting"
                    color="secondary"
                    data-testid="last-snapshot">
                    {lastSnapshotText}
                  </Text>
                  <Button
                    label="Log out"
                    icon={
                      <Icon icon={ArrowRightStartOnRectangleIcon} size="sm" />
                    }
                    variant="ghost"
                    size="sm"
                    isLoading={isLoggingOut}
                    onClick={onLogout}
                    data-testid="logout"
                  />
                </VStack>
              )}
            </SideNavSection>
          }>
          <SideNavSection title="Cockpit" isHeaderHidden>
            <SideNavItem
              label="Slots"
              icon={ServerStackIcon}
              isSelected={view === "slots"}
              onClick={() => setView("slots")}
              endContent={<Badge label={slotCount} />}
              data-testid="destination-slots"
            />
            <SideNavItem
              label="Exits"
              icon={GlobeAltIcon}
              isSelected={view === "exits"}
              onClick={() => {
                setExitFocus(null);
                setView("exits");
              }}
              data-testid="destination-exits"
            />
            <SideNavItem
              label="Commands"
              icon={CommandLineIcon}
              isSelected={view === "commands"}
              onClick={() => setView("commands")}
              data-testid="destination-commands"
            />
            <SideNavItem
              label="Config"
              icon={Cog6ToothIcon}
              isSelected={view === "config"}
              onClick={() => setView("config")}
              data-testid="destination-config"
            />
          </SideNavSection>
        </SideNav>
      }>
      <Layout
        height="fill"
        padding={0}
        contentWidth={view === "config" ? 640 : undefined}
        header={
          isStale ? (
            <LayoutHeader hasDivider label="Live feed status">
              <Section variant="transparent" padding={4}>
                <StaleFeedBanner
                  status={status}
                  lastSnapshotAt={lastSnapshotAt}
                />
              </Section>
            </LayoutHeader>
          ) : undefined
        }
        content={
          <LayoutContent
            // The settings template brings its own padded Layout with a
            // footer. Outer padding would push that fill-height footer past the
            // viewport, so Config is flush to the shell's content region.
            padding={
              view === "slots" || view === "exits" || view === "config"
                ? 0
                : 4
            }>
            {snapshot === null ? (
              <Section variant="transparent" padding={4}>
                <Text type="supporting">Waiting for the first snapshot…</Text>
              </Section>
            ) : (
              <>
                {view === "slots" && (
                  <SlotsDestination
                    snapshot={snapshot}
                    isFeedDown={isStale}
                    onOpenConfig={() => setView("config")}
                    onOpenExits={slot => {
                      setExitFocus(slot);
                      setView("exits");
                    }}
                  />
                )}

                {view === "exits" && (
                  <ExitsDestination
                    snapshot={snapshot}
                    initialSlotFilter={exitFocus ?? undefined}
                  />
                )}

                {view === "commands" && (
                  <CommandsDestination snapshot={snapshot} />
                )}

                {view === "config" && <ConfigDestination snapshot={snapshot} />}
              </>
            )}
          </LayoutContent>
        }
      />
    </AppShell>
  );
}
