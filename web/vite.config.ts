import react from "@vitejs/plugin-react";
import stylex from "@stylexjs/unplugin";
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const protocolModule = fileURLToPath(
  new URL("../packages/protocol/src/index.ts", import.meta.url),
);
const machinesModule = fileURLToPath(
  new URL("../packages/protocol/src/machines/index.ts", import.meta.url),
);

// `stylex.vite()` compiles only your own source. Astryx packages ship prebuilt
// CSS; the plugin exists because some page templates carry their layout in
// `stylex.create()`, and without a compiler those throw at runtime.
export default defineConfig({
  plugins: [stylex.vite(), react()],
  resolve: {
    alias: {
      // The shared wire contract lives outside this npm project, so the worker,
      // the cockpit and the tests all compile against one file rather than a
      // hand-copied mirror.
      // The machines subpath comes first so it is not swallowed by the package
      // root alias.
      "@tuxpool/protocol/machines": machinesModule,
      "@tuxpool/protocol": protocolModule,
    },
  },
  server: {
    fs: {
      // The module above is outside Vite's project root; allow the repo root so
      // dev and build both read it without reinstalling dependencies here.
      allow: [repoRoot],
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
