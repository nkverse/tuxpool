import "./dev-stylex.ts";
import "./globals.css";

import { Theme } from "@astryxdesign/core/theme";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App.tsx";
import { defaultThemeSlug, themes } from "./astryx-themes.ts";
import { setRequestInspector } from "./request-inspector.ts";

const root = document.getElementById("root");
if (root === null) throw new Error("missing #root element");

async function start(container: HTMLElement): Promise<void> {
  // The v5 inspector is a development toy. It is imported dynamically and only
  // under DEV, so a production build has no path to it.
  if (import.meta.env.DEV) {
    try {
      const { createBrowserInspector } = await import("@statelyai/inspect");
      const inspector = createBrowserInspector({ autoStart: false });
      inspector.start();
      setRequestInspector(inspector.inspect);
    } catch {
      // An unavailable inspector must never keep the cockpit from rendering.
    }
  }

  createRoot(container).render(
    <StrictMode>
      {/* The cockpit is dark by contract; `data-theme` on <html> keeps the first
          paint dark before React runs. */}
      <Theme theme={themes[defaultThemeSlug]} mode="dark">
        <App />
      </Theme>
    </StrictMode>,
  );
}

void start(root);
