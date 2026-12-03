/**
 * StyleX's Vite plugin serves compiled CSS and an HMR runtime from virtual
 * modules during development. Production gets the same CSS through the normal
 * bundle, so this file is a dev-only shim and must load before the app renders.
 */
if (import.meta.env.DEV) {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "/virtual:stylex.css";
  document.head.append(link);
  await import("virtual:stylex:runtime");
}
