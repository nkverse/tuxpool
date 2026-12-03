// Copyright (c) Meta Platforms, Inc. and affiliates.

import type { FormEvent } from "react";
import { useCallback, useEffect, useState } from "react";

import { AppShell } from "@astryxdesign/core/AppShell";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { NavIcon } from "@astryxdesign/core/NavIcon";
import { Section } from "@astryxdesign/core/Section";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { TopNav, TopNavHeading } from "@astryxdesign/core/TopNav";
import { useAnnounce } from "@astryxdesign/core/hooks";
import { ServerStackIcon } from "@heroicons/react/24/outline";

import { CommandLog } from "./CommandLog";
import { ConfigEditor } from "./ConfigEditor";
import { ExitTable } from "./ExitTable";
import { SlotTable } from "./SlotTable";
import type { FeedStatus } from "./feed";
import { SESSION_EXPIRED_EVENT, checkSession, logIn, logOut } from "./session";
import { deriveSlotRows } from "./slot-table-model.ts";
import { computeTotals } from "./totals";
import type { PoolTotals } from "./totals";
import { useLiveFeed } from "./use-live-feed";

type Phase = "checking" | "signedOut" | "signedIn";

/** In-memory views; there is deliberately no router and no history. */
type View = "slots" | "exits" | "commands" | "config";

const SESSION_ENDED = "Your session ended. Log in again.";
const UNREACHABLE = "Could not reach the pool. Try again.";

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

export default function Cockpit() {
  const [phase, setPhase] = useState<Phase>("checking");
  const [notice, setNotice] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const announce = useAnnounce();

  const expire = useCallback(() => {
    setNotice(SESSION_ENDED);
    setPhase("signedOut");
    announce(SESSION_ENDED, "assertive");
  }, [announce]);

  // A reload re-asks the worker; the HttpOnly cookie is the session.
  useEffect(() => {
    let cancelled = false;
    void checkSession()
      .then(valid => {
        if (cancelled) return;
        setPhase(valid ? "signedIn" : "signedOut");
      })
      .catch(() => {
        if (!cancelled) setPhase("signedOut");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // A later authenticated request that answers 401 ends the session here.
  useEffect(() => {
    window.addEventListener(SESSION_EXPIRED_EVENT, expire);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, expire);
  }, [expire]);

  // Coming back to the tab re-checks the cookie, so a revoked session shows
  // the login screen with an explanation instead of stale data.
  useEffect(() => {
    if (phase !== "signedIn") return;
    let cancelled = false;

    const recheck = () => {
      if (document.visibilityState === "hidden") return;
      void checkSession()
        .then(valid => {
          if (!cancelled && !valid) expire();
        })
        .catch(() => {
          // A transport failure is not proof of expiry; wait for the next check.
        });
    };

    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [phase, expire]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;

    if (token === "") {
      setError("Enter the pool token.");
      announce("Enter the pool token.", "assertive");
      return;
    }

    setIsSubmitting(true);
    setError(null);

    // Start the request, then clear the field copy of the secret. The message
    // below never includes what was submitted.
    const pending = logIn(token);
    setToken("");

    try {
      const result = await pending;
      if (!result.ok) {
        setError(result.message);
        announce(result.message, "assertive");
        return;
      }
      setNotice(null);
      setPhase("signedIn");
    } catch {
      setError(UNREACHABLE);
      announce(UNREACHABLE, "assertive");
    } finally {
      setToken("");
      setIsSubmitting(false);
    }
  }

  async function handleLogout() {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      await logOut();
    } catch {
      // Return to login even if the worker was unreachable: the local view
      // must not keep showing pool data.
    } finally {
      setToken("");
      setError(null);
      setNotice(null);
      setPhase("signedOut");
      setIsLoggingOut(false);
    }
  }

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
                  onClick={handleLogout}
                  data-testid="logout"
                />
              </HStack>
            ) : null
          }
        />
      }>
      <VStack width="100%" hAlign="center">
        {phase === "checking" ? (
          <Text type="supporting">Checking session…</Text>
        ) : phase === "signedIn" ? (
          <LiveCockpit />
        ) : (
          <VStack gap={4} width="100%" maxWidth={420}>
            <VStack gap={2}>
              <Heading level={2}>Log in</Heading>
              <Text type="supporting">
                Enter the pool token to open the cockpit.
              </Text>
            </VStack>

            {notice !== null && (
              <Banner status="warning" title={notice} container="card" />
            )}

            <form onSubmit={handleSubmit}>
              <VStack gap={4}>
                <TextInput
                  label="Pool token"
                  type="password"
                  value={token}
                  onChange={setToken}
                  isRequired
                  hasAutoFocus
                  autoComplete="off"
                  status={
                    error === null
                      ? undefined
                      : { type: "error", message: error }
                  }
                  data-testid="login-token"
                />
                <Button
                  label="Log in"
                  type="submit"
                  variant="primary"
                  isLoading={isSubmitting}
                  data-testid="login-submit"
                />
              </VStack>
            </form>
          </VStack>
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
function LiveCockpit() {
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
          <PoolTotalsRow totals={totals} />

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
            <Section
              role="tabpanel"
              id="panel-slots"
              aria-labelledby="tab-slots"
              padding={0}
              variant="transparent"
              dividers={["top"]}>
              <SlotTable
                slots={snapshot.slots}
                configSlots={snapshot.config.slots}
                repo={snapshot.repo}
                now={snapshot.now}
                defaults={snapshot.config.defaults}
                commands={snapshot.commands}
                isFeedDown={isStale}
                onOpenConfig={() => setView("config")}
              />
            </Section>
          )}

          {view === "exits" && (
            <Section
              role="tabpanel"
              id="panel-exits"
              aria-labelledby="tab-exits"
              padding={0}
              variant="transparent"
              dividers={["top"]}>
              <ExitTable snapshot={snapshot} />
            </Section>
          )}

          {view === "commands" && (
            <Section
              role="tabpanel"
              id="panel-commands"
              aria-labelledby="tab-commands"
              padding={0}
              variant="transparent"
              dividers={["top"]}>
              <CommandLog snapshot={snapshot} />
            </Section>
          )}

          {view === "config" && (
            <Section
              role="tabpanel"
              id="panel-config"
              aria-labelledby="tab-config"
              padding={0}
              variant="transparent"
              dividers={["top"]}>
              <ConfigEditor config={snapshot.config} />
            </Section>
          )}
        </>
      )}
    </VStack>
  );
}

function PoolTotalsRow({ totals }: { totals: PoolTotals }) {
  const items = [
    { label: "Exits", value: totals.exits, testId: "totals-exits" },
    { label: "Unique IPs", value: totals.uniqueIps, testId: "totals-unique-ips" },
    { label: "Leasable", value: totals.leasable, testId: "totals-leasable" },
    {
      label: "Connected slots",
      value: totals.connectedSlots,
      testId: "totals-connected-slots",
    },
    {
      label: "Changes spent",
      value: totals.changesSpent,
      testId: "totals-changes-spent",
    },
    {
      label: "Allowance left",
      // `null` means no connected slot is metered; say so, do not show a 0.
      value: totals.allowanceLeft ?? "unmetered",
      testId: "totals-allowance-left",
    },
    {
      label: "Duplicates removed",
      value: totals.duplicatesRemoved,
      testId: "totals-duplicates-removed",
    },
  ];

  return (
    <Grid columns={{ minWidth: 150, max: 7, repeat: "fit" }} gap={3}>
      {items.map(item => (
        <Card key={item.label}>
          <VStack gap={1}>
            <Text type="label" color="secondary">
              {item.label}
            </Text>
            <Text
              size="2xl"
              weight="semibold"
              hasTabularNumbers={typeof item.value === "number"}
              data-testid={item.testId}>
              {String(item.value)}
            </Text>
          </VStack>
        </Card>
      ))}
    </Grid>
  );
}
