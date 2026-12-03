import react from "@vitejs/plugin-react";
import stylex from "@stylexjs/unplugin";
import { defineConfig } from "vite";

// `stylex.vite()` compiles only your own source. Astryx packages ship prebuilt
// CSS; the plugin exists because some page templates carry their layout in
// `stylex.create()`, and without a compiler those throw at runtime.
export default defineConfig({
  plugins: [stylex.vite(), react()],
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
