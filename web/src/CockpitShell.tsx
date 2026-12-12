// Copyright (c) Meta Platforms, Inc. and affiliates.

import { useEffect, useRef, useState } from "react";

import { AppShell } from "@astryxdesign/core/AppShell";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Center } from "@astryxdesign/core/Center";
import { Icon } from "@astryxdesign/core/Icon";
import { NavIcon } from "@astryxdesign/core/NavIcon";
import {
  SideNav,
  SideNavHeading,
  SideNavItem,
  SideNavSection,
} from "@astryxdesign/core/SideNav";
import { Spinner } from "@astryxdesign/core/Spinner";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { useAnnounce } from "@astryxdesign/core/hooks";
import {
  ArrowRightStartOnRectangleIcon,
  Cog6ToothIcon,
  CommandLineIcon,
  GlobeAltIcon,
  ServerStackIcon,
} from "@heroicons/react/24/outline";

import { CommandsDestination } from "./CommandsDestination.tsx";
import { ConfigDestination } from "./ConfigDestination.tsx";
import { ExitsDestination } from "./ExitsDestination.tsx";
import { LoginScreen } from "./LoginScreen.tsx";
import { SlotsDestination } from "./SlotsDestination.tsx";
import type { FeedStatus } from "./feed.ts";
import { deriveSlotRows } from "./slot-table-model.ts";
import { useLiveFeed } from "./use-live-feed.ts";

export type Phase = "checking" | "signedOut" | "signedIn";

/** Hash-addressed destinations; no router library. */
type View = "slots" | "exits" | "commands" | "config";

/**
 * The one destination-to-hash map. Rail hrefs read their hash from here and
 * `goToView` writes the same hash; neither sets view state directly, so the
 * hashchange handler (plus the initial hash read) is the only view source.
 */
const DESTINATIONS = {
  slots: "#/slots",
  exits: "#/exits",
  commands: "#/commands",
  config: "#/config",
} as const satisfies Record<View, string>;

function viewFromHash(): View {
  const view = (
    Object.entries(DESTINATIONS) as Array<[View, string]>
  ).find(([, href]) => window.location.hash === href)?.[0];
  return view ?? "slots";
}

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
  onDismissNotice: () => void;
}

/** The shell for the session screens that have no navigation rail. */
export function CockpitShell({
  phase,
  notice,
  isLoggingOut,
  onLogout,
  onSignedIn,
  onDismissNotice,
}: CockpitShellProps) {
  // 0.7.17 useAnnounce instances share one pair of live regions, so this
  // announcer joins App's instead of duplicating it. The Spinners below carry
  // aria-hidden so their built-in announce stays silent and only this
  // ref-guarded polite announce speaks, once, without the ellipsis.
  const announce = useAnnounce();
  const hasAnnouncedChecking = useRef(false);
  useEffect(() => {
    if (phase === "checking" && !hasAnnouncedChecking.current) {
      hasAnnouncedChecking.current = true;
      announce("Checking session", "polite");
    }
  }, [phase, announce]);

  if (phase === "signedIn") {
    return <SignedInCockpit isLoggingOut={isLoggingOut} onLogout={onLogout} />;
  }

  return (
    <AppShell variant="wash" contentPadding={6}>
      {phase === "checking" ? (
        <Center width="100%" height="100%">
          <Spinner label="Checking session…" aria-hidden={true} />
        </Center>
      ) : (
        <LoginScreen
          notice={notice}
          onSignedIn={onSignedIn}
          onDismissNotice={onDismissNotice}
        />
      )}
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
          : "Showing the last snapshot. Reconnecting automatically."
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
  const [view, setView] = useState<View>(viewFromHash);
  const [isRailCollapsed, setIsRailCollapsed] = useState(false);
  // Rotate is exit-scoped, so the slot inspector hands this slot to Exits.
  const [exitFocus, setExitFocus] = useState<string | null>(null);
  const announce = useAnnounce();
  const hasAnnouncedWaiting = useRef(false);

  useEffect(() => {
    const syncView = () => setView(viewFromHash());
    window.addEventListener("hashchange", syncView);
    return () => window.removeEventListener("hashchange", syncView);
  }, []);

  useEffect(() => {
    if (snapshot === null && !hasAnnouncedWaiting.current) {
      hasAnnouncedWaiting.current = true;
      announce("Waiting for the first snapshot", "polite");
    }
  }, [snapshot, announce]);

  // Programmatic navigation only writes the hash; the hashchange handler
  // above is the sole view-state writer after the initial read.
  const goToView = (next: View) => {
    const hash = DESTINATIONS[next];
    if (window.location.hash !== hash) {
      window.location.hash = hash;
    }
  };

  return (
    <AppShell
      contentPadding={0}
      banner={
        isStale ? (
          <StaleFeedBanner status={status} lastSnapshotAt={lastSnapshotAt} />
        ) : undefined
      }
      mobileNav={{ breakpoint: "md" }}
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
              <SideNavItem
                label={FEED_LABEL[status]}
                aria-label={`Live feed ${FEED_LABEL[status]}. ${lastSnapshotText}`}
                icon={
                  <StatusDot
                    variant={FEED_DOT[status]}
                    label={`Live feed ${FEED_LABEL[status]}`}
                    isPulsing={
                      status === "connecting" || status === "reconnecting"
                    }
                  />
                }
                data-testid="feed-status"
              />
              {!isRailCollapsed && (
                <Text
                  type="supporting"
                  color="secondary"
                  data-testid="last-snapshot">
                  {lastSnapshotText}
                </Text>
              )}
              <SideNavItem
                label="Log out"
                icon={ArrowRightStartOnRectangleIcon}
                isDisabled={isLoggingOut}
                onClick={onLogout}
                data-testid="logout"
              />
            </SideNavSection>
          }>
          <SideNavSection title="Cockpit" isHeaderHidden>
            <SideNavItem
              label="Slots"
              icon={ServerStackIcon}
              href={DESTINATIONS.slots}
              isSelected={view === "slots"}
              endContent={<Badge label={slotCount} />}
              data-testid="destination-slots"
            />
            <SideNavItem
              label="Exits"
              icon={GlobeAltIcon}
              href={DESTINATIONS.exits}
              isSelected={view === "exits"}
              onClick={() => setExitFocus(null)}
              data-testid="destination-exits"
            />
            <SideNavItem
              label="Commands"
              icon={CommandLineIcon}
              href={DESTINATIONS.commands}
              isSelected={view === "commands"}
              data-testid="destination-commands"
            />
            <SideNavItem
              label="Config"
              icon={Cog6ToothIcon}
              href={DESTINATIONS.config}
              isSelected={view === "config"}
              data-testid="destination-config"
            />
          </SideNavSection>
        </SideNav>
      }>
      {snapshot === null ? (
        <Center width="100%" height="100%">
          <Spinner label="Waiting for the first snapshot…" aria-hidden={true} />
        </Center>
      ) : view === "slots" ? (
        <SlotsDestination
          snapshot={snapshot}
          onOpenConfig={() => goToView("config")}
          onOpenExits={slot => {
            setExitFocus(slot);
            goToView("exits");
          }}
        />
      ) : view === "exits" ? (
        <ExitsDestination
          snapshot={snapshot}
          initialSlotFilter={exitFocus ?? undefined}
        />
      ) : view === "commands" ? (
        <CommandsDestination
          snapshot={snapshot}
          onOpenSlots={() => goToView("slots")}
        />
      ) : (
        <ConfigDestination snapshot={snapshot} />
      )}
    </AppShell>
  );
}
