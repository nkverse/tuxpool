// Copyright (c) Meta Platforms, Inc. and affiliates.

import { useCallback, useEffect, useState } from "react";

import { useAnnounce } from "@astryxdesign/core/hooks";

import { CockpitShell } from "./CockpitShell.tsx";
import type { Phase } from "./CockpitShell.tsx";
import { SESSION_EXPIRED_EVENT, checkSession, logOut } from "./session.ts";

const SESSION_ENDED = "Your session ended. Log in again.";

/** Session lifecycle and the composition of the cockpit's top-level screens. */
export default function Cockpit() {
  const [phase, setPhase] = useState<Phase>("checking");
  const [notice, setNotice] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const announce = useAnnounce();

  const expire = useCallback(() => {
    setNotice(SESSION_ENDED);
    setPhase("signedOut");
    announce(SESSION_ENDED, "assertive");
  }, [announce]);

  // A reload re-asks the Pool server; the HttpOnly cookie is the session.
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

  async function handleLogout() {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      await logOut();
    } catch {
      // Return to login even if the server was unreachable: the local view
      // must not keep showing pool data.
    } finally {
      setNotice(null);
      setPhase("signedOut");
      setIsLoggingOut(false);
    }
  }

  return (
    <CockpitShell
      phase={phase}
      notice={notice}
      isLoggingOut={isLoggingOut}
      onLogout={handleLogout}
      onSignedIn={() => {
        setNotice(null);
        setPhase("signedIn");
      }}
      onDismissNotice={() => setNotice(null)}
    />
  );
}
