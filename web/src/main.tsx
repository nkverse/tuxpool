import "./dev-stylex";
import "./globals.css";

import { Theme } from "@astryxdesign/core/theme";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { defaultThemeSlug, themes } from "./astryx-themes";

const root = document.getElementById("root");
if (root === null) throw new Error("missing #root element");

createRoot(root).render(
  <StrictMode>
    {/* The cockpit is dark by contract; `data-theme` on <html> keeps the first
        paint dark before React runs. */}
    <Theme theme={themes[defaultThemeSlug]} mode="dark">
      <App />
    </Theme>
  </StrictMode>,
);
