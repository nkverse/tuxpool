// A stand-in for OpenSSH's reverse-forward client, so the tunnel reporter can be
// driven with a real child process instead of a mocked stream.
//
// It reads the `0:127.0.0.1:<port>` argument exactly like ssh would, prints the
// allocated-port line on stderr, then waits until it is killed. Tests shorten
// the wait with FAKE_SSH_EXIT_AFTER_MS and suppress the line with FAKE_SSH_SILENT.

const forwarded = process.argv.find((arg) => /^0:127\.0\.0\.1:\d+$/.test(arg));
const gatewayPort = forwarded === undefined ? 0 : Number(forwarded.split(":").at(-1));
const silent = process.env.FAKE_SSH_SILENT === "1";

if (forwarded !== undefined && !silent) {
  const explicit = process.env.FAKE_SSH_PORT;
  const allocated =
    explicit !== undefined
      ? Number(explicit)
      : process.env.FAKE_SSH_ALLOCATED === "gateway"
        ? gatewayPort
        : gatewayPort + 10000;
  process.stderr.write(
    `Allocated port ${allocated} for remote forward to 127.0.0.1:${gatewayPort}\n`,
  );
}

const exitAfter = Number(process.env.FAKE_SSH_EXIT_AFTER_MS ?? "0");
if (Number.isFinite(exitAfter) && exitAfter > 0) {
  setTimeout(() => process.exit(0), exitAfter);
}

process.on("SIGTERM", () => process.exit(0));
