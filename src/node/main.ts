/**
 * Entry point for the self-hosted Node server process.
 *
 * Reads configuration from the environment, starts the server and logs only to
 * stdout/stderr. SIGINT and SIGTERM close the HTTP server, WebSockets, timer
 * and SQLite connection cleanly.
 */
import { readNodeServerConfig } from "./config.ts";
import { startNodeServer } from "./server.ts";

async function main(): Promise<void> {
  const config = readNodeServerConfig();
  const server = await startNodeServer({ config });
  console.log(`tuxpool listening on ${server.url} data=${config.dataDir}`);
  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    console.log(`tuxpool stopping (${signal})`);
    void server.close().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error(`tuxpool shutdown failed: ${(error as Error).message}`);
        process.exit(1);
      },
    );
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => shutdown(signal));
  }
}

main().catch((error: unknown) => {
  console.error(`tuxpool failed to start: ${(error as Error).message}`);
  process.exit(1);
});
