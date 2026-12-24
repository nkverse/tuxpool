// A stand-in for the root commands the VPN tunnel supervisor runs: preflight
// checks, apt install, ip/netns setup, OpenVPN and microsocks. Tests drive it
// through the injected child-process seam so no real sudo, namespace or VPN
// binary is needed.
import fs from "node:fs";

const logPath = process.env.FAKE_VPN_LOG;
function log(entry) {
  if (logPath === undefined || logPath === "") return;
  fs.appendFileSync(
    logPath,
    `${JSON.stringify({ ...entry, ts: Date.now() })}\n`,
    "utf8",
  );
}

const [command = "", ...args] = process.argv.slice(2);
const joined = args.join(" ");

function installed(name) {
  const configured = (process.env.FAKE_VPN_BINARIES ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value !== "");
  if (configured.includes(name)) return true;
  const marker = process.env.FAKE_VPN_INSTALLED_FILE;
  if (marker === undefined || marker === "") return false;
  try {
    return fs.readFileSync(marker, "utf8").split(/\s+/).includes(name);
  } catch {
    return false;
  }
}

function programIn(namespaceArgs) {
  if (
    namespaceArgs[0] === "ip" &&
    namespaceArgs[1] === "netns" &&
    namespaceArgs[2] === "exec"
  ) {
    return namespaceArgs[4] ?? "";
  }
  return "";
}

const program = command === "sudo" && args[0] === "-n" ? programIn(args.slice(1)) : programIn(args);
const isTee = command === "sudo" && args[0] === "-n" && args[1] === "tee";
let teeInput;
if (isTee) {
  try {
    teeInput = fs.readFileSync(0, "utf8");
  } catch {
    teeInput = "";
  }
}

if (program !== "openvpn" && program !== "microsocks") {
  log({
    event: "spawn",
    command,
    args,
    pid: process.pid,
    program,
    ...(isTee ? { input: teeInput } : {}),
  });
}

if (program === "openvpn" || program === "microsocks") {
  const stop = (signal) => {
    log({ event: "signal", program, pid: process.pid, signal });
    process.exit(0);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGHUP", () => stop("SIGHUP"));
  log({ event: "spawn", command, args, pid: process.pid, program });
  if (program === "openvpn") {
    const pushedDns = process.env.FAKE_VPN_OPENVPN_DNS;
    if (pushedDns !== undefined && pushedDns !== "") {
      process.stdout.write(
        `PUSH: Received control message: 'PUSH_REPLY,dhcp-option DNS ${pushedDns},redirect-gateway def1'\n`,
      );
    }
    if (process.env.FAKE_VPN_OPENVPN_NO_INIT !== "1") {
      process.stdout.write("Initialization Sequence Completed\n");
    }
  }
  const exitEnv =
    program === "openvpn"
      ? "FAKE_VPN_OPENVPN_EXIT_AFTER_MS"
      : "FAKE_VPN_MICROSOCKS_EXIT_AFTER_MS";
  const exitAfter = Number(process.env[exitEnv] ?? "0");
  if (Number.isFinite(exitAfter) && exitAfter > 0) {
    setTimeout(() => {
      log({ event: "exit", program, pid: process.pid, code: 1 });
      process.exit(1);
    }, exitAfter);
  } else {
    setInterval(() => {}, 1 << 30);
  }
} else if (command === "sh" && args[0] === "-c") {
  const script = args[1] ?? "";
  const binaryMatch = /^command -v ([A-Za-z0-9_-]+)\b/.exec(script);
  if (binaryMatch !== null) {
    process.exit(installed(binaryMatch[1]) ? 0 : 1);
  }
  if (script.startsWith("test -c /dev/net/tun")) {
    process.exit(process.env.FAKE_VPN_TUN === "missing" ? 1 : 0);
  }
  process.exit(1);
} else if (command === "sudo" && args[0] === "-n" && args[1] === "true") {
  process.exit(process.env.FAKE_VPN_SUDO === "fail" ? 1 : 0);
} else if (command === "sudo" && args[0] === "-n" && args[1] === "apt-get") {
  if (args.includes("install")) {
    const delay = Number(process.env.FAKE_VPN_INSTALL_DELAY_MS ?? "0");
    if (Number.isFinite(delay) && delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    if (process.env.FAKE_VPN_INSTALL === "fail") {
      process.stderr.write("fake apt install refused\n");
      process.exit(1);
    }
    const marker = process.env.FAKE_VPN_INSTALLED_FILE;
    if (marker !== undefined && marker !== "") {
      fs.writeFileSync(marker, "openvpn microsocks\n", "utf8");
    }
  }
  process.exit(0);
} else if (command === "sudo" && args[0] === "-n" && args[1] === "ip") {
  const failMatch = process.env.FAKE_VPN_IP_FAIL ?? "";
  if (failMatch !== "" && joined.includes(failMatch)) {
    process.stderr.write(`fake ip refused: ${joined}\n`);
    process.exit(1);
  }
  process.exit(0);
} else if (command === "sudo" && args[0] === "-n" && args[1] === "sysctl") {
  process.exit(process.env.FAKE_VPN_SYSCTL_FAIL === "1" ? 1 : 0);
} else if (command === "sudo" && args[0] === "-n" && args[1] === "iptables") {
  process.exit(process.env.FAKE_VPN_IPTABLES_FAIL === "1" ? 1 : 0);
} else if (isTee) {
  process.stdout.write(teeInput ?? "");
  process.exit(0);
} else if (command === "ip" && args[0] === "route" && args[1] === "show") {
  const hostInterface = process.env.FAKE_VPN_HOST_IFACE ?? "eth0";
  process.stdout.write(`default via 10.0.0.1 dev ${hostInterface} proto dhcp src 10.0.0.2\n`);
  process.exit(0);
} else {
  process.exit(0);
}
