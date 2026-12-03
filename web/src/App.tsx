// Copyright (c) Meta Platforms, Inc. and affiliates.

import type { FormEvent } from "react";
import { useCallback, useEffect, useState } from "react";

import { AppShell } from "@astryxdesign/core/AppShell";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { NavIcon } from "@astryxdesign/core/NavIcon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { TopNav, TopNavHeading } from "@astryxdesign/core/TopNav";
import { useAnnounce } from "@astryxdesign/core/hooks";
import { ServerStackIcon } from "@heroicons/react/24/outline";

import { SESSION_EXPIRED_EVENT, checkSession, logIn, logOut } from "./session";

type Phase = "checking" | "signedOut" | "signedIn";

const SESSION_ENDED = "Your session ended. Log in again.";
const UNREACHABLE = "Could not reach the pool. Try again.";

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
          <VStack gap={2} width="100%" maxWidth={1100}>
            <Heading level={2}>Cockpit</Heading>
            <Text>Live inventory arrives next.</Text>
          </VStack>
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
