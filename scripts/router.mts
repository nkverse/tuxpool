/**
 * Gateway relay Router entry point.
 *
 *   node --import tsx scripts/router.mts
 *
 * Reads the operator configuration from the environment, starts the stable
 * SOCKS listener and the loopback admin listener, and closes both on SIGTERM or
 * SIGINT. A missing or invalid value is logged with the variable name and exits
 * non-zero, so systemd reports a failed start rather than a half-configured
 * Router.
 */
import { routerConfigFromEnv } from "../src/tuxler/router-config.ts";
import { startRouter } from "../src/tuxler/router.ts";

const log = (line: string): void => console.log(`router ${line}`);

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

try {
  const config = routerConfigFromEnv();
  const router = await startRouter(config, { log });
  log(
    `listening socks=${router.socksUrl} admin=${router.adminUrl}` +
      ` routes=${config.routePortMin}-${config.routePortMax}`,
  );

  const shutdown = (signal: string): void => {
    log(`stopping (${signal})`);
    void router
      .close()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        console.error(`router: ${describe(error)}`);
        process.exit(1);
      });
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
} catch (error) {
  console.error(`router: ${describe(error)}`);
  process.exit(1);
}
