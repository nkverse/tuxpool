// A stand-in for OpenSSH's reverse-forward client, so the tunnel reporter can be
// driven with a real child process instead of a mocked stream.
//
// It reads the reverse argument exactly like ssh would: `0:<host>:<port>` or
// `<bind>:<port>:<host>:<port>`. OpenSSH prints the allocated-port line only when
// it picked the port itself, so the fixture stays silent for an explicit port
// and exits unless FAKE_SSH_SILENT suppresses the line for the allocating form.
// Like OpenSSH, it stays alive until explicitly killed; FAKE_SSH_EXIT_AFTER_MS
// shortens that wait to simulate an ssh process that dies.

const reverse = process.argv.find((arg) => /^(?:[^:]+:)?\d+:[^:]*:\d+$/.test(arg));
const parts = reverse === undefined ? [] : reverse.split(":");
const requested = parts.length >= 3 ? Number(parts[parts.length - 3]) : 0;
const gatewayPort = parts.length >= 3 ? Number(parts[parts.length - 1]) : 0;
const silent = process.env.FAKE_SSH_SILENT === "1";

if (parts.length >= 3 && requested === 0 && !silent) {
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
} else {
  // A listener alone does not hold the event loop open, so without this an
  // idle child would exit at once and race the tunnel's accept window.
  setInterval(() => {}, 1 << 30);
}

process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
