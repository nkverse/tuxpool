/**
 * Scaffold one ticket in the local issue tracker.
 *
 *   npm run issue:new -- <feature-slug> "<Ticket title>" [--status <status>]
 *                       [--blocked-by <nn,...>] [--dry-run]
 *
 * Writes `.scratch/<feature>/issues/<NN>-<slug>.md` in the shape enforced by
 * `docs/agents/spec-contracts.md`, with the next contiguous number after the
 * tickets already in the feature. The number, slug and directories are
 * derived here so a hand-written file cannot drift from the contract
 * (combined tickets, a wrong heading number, a missing field). It refuses to
 * overwrite an existing file and, with `--dry-run`, writes nothing.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** The five triage roles from `docs/agents/triage-labels.md`; a new ticket starts at `needs-triage`. */
const statuses = ["needs-triage", "needs-info", "ready-for-agent", "ready-for-human", "wontfix"] as const;
const allowedStatuses = new Set<string>(statuses);

const USAGE = `usage: npm run issue:new -- <feature-slug> "<Ticket title>" [options]

  <feature-slug>          directory under .scratch/ (created if new)
  <Ticket title>          used for the heading, the slug and the placeholders

Options:
  --status <status>       one of: ${statuses.join(", ")} (default: needs-triage)
  --blocked-by <nn,...>   comma list of ticket numbers (default: none)
  --dry-run               print the path and content, write nothing
  --help, -h              show this message

Example:
  npm run issue:new -- astryx-ui-audit "Add a favicon" --blocked-by 01`;

function fail(message: string): never {
  const indented = message
    .split("\n")
    .map((line) => (line === "" ? "" : `  ${line}`))
    .join("\n");
  console.error(`issue-new: FAIL\n${indented}`);
  process.exit(1);
}

function slugify(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

/**
 * Normalise a supplied title for the heading: one line, no em dash, no tab
 * (the prose rules in `.scratch/` ban both), no leading `# <NN>:` the caller
 * may have included, and a capital first letter, as in the existing tickets.
 */
function cleanTitle(raw: string): string {
  const oneLine = raw
    .replace(/[—–]/g, "-")
    .replace(/[\t\r\n]+/g, " ")
    .replace(/^\s*#+\s*(?:\d+\s*:\s*)?/, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s+([,.;:!?)]|$)/g, "$1")
    .replace(/\s+$/, "");
  const at = oneLine.search(/[A-Za-z]/);
  if (at === -1) return oneLine;
  const first = oneLine.charAt(at);
  return first < "a" || first > "z"
    ? oneLine
    : `${oneLine.slice(0, at)}${first.toUpperCase()}${oneLine.slice(at + 1)}`;
}

function parseBlockedBy(raw: string | undefined): number[] {
  if (raw === undefined) return [];
  const numbers: number[] = [];
  for (const token of raw.split(/[,\s]+/).filter((part) => part !== "")) {
    if (!/^\d{1,3}$/.test(token)) {
      fail(
        `invalid --blocked-by "${raw}": use a comma list of ticket numbers, for example --blocked-by 01,02.\n\n${USAGE}`,
      );
    }
    const number = Number(token);
    if (!numbers.includes(number)) numbers.push(number);
  }
  if (numbers.length === 0) fail(`missing value for --blocked-by.\n\n${USAGE}`);
  return numbers;
}

/** Highest ticket number already in the feature, or 0 when it has none. */
function highestNumber(issuesDirectory: string): number {
  if (!existsSync(issuesDirectory)) return 0;
  let highest = 0;
  for (const entry of readdirSync(issuesDirectory, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const match = /^(\d{2})-(.+)\.md$/.exec(entry.name);
    if (match !== null) highest = Math.max(highest, Number(match[1]));
  }
  return highest;
}

function ticketContent(options: {
  number: number;
  title: string;
  status: string;
  blockedBy: number[];
}): string {
  const blocked =
    options.blockedBy.length === 0
      ? "None (can start immediately)"
      : options.blockedBy.map((number) => String(number).padStart(2, "0")).join(", ");
  return [
    `# ${String(options.number).padStart(2, "0")}: ${options.title}`,
    "",
    `**What to build:** TODO: describe the user-visible outcome for "${options.title}".`,
    "",
    `**Blocked by:** ${blocked}`,
    "",
    `**Status:** ${options.status}`,
    "",
    "## Acceptance criteria",
    "",
    `- [ ] TODO: add an observable acceptance criterion for "${options.title}".`,
    "",
  ].join("\n");
}

/**
 * Self-check the emitted shape the way `scripts/check-issues.mts` would
 * (heading number matches the file, fields in order, a checkbox, no em dash
 * or tab). `checkTicket` there is not exported, so the check is restated
 * here rather than contorted into a shared module.
 */
function shapeErrors(content: string, number: number, name: string): string[] {
  const errors: string[] = [];
  const lines = content.split("\n");

  const fileMatch = /^(\d{2})-(.+)\.md$/.exec(name);
  if (fileMatch === null || Number(fileMatch[1]) !== number) {
    errors.push(`filename "${name}" does not start with ${String(number).padStart(2, "0")}-`);
  }
  const title = /^#\s+(\d+)\s*:\s*(.+)$/.exec(lines[0] ?? "");
  if (title === null) {
    errors.push("first line is not a `# <NN>: <title>` heading");
  } else if (Number(title[1]) !== number) {
    errors.push(`heading number ${title[1]} does not match file number ${String(number).padStart(2, "0")}`);
  }

  const at = (pattern: RegExp): number => lines.findIndex((line) => pattern.test(line));
  const whatAt = at(/^\*\*What to build:\*\*\s*\S/);
  const blockedAt = at(/^\*\*Blocked by:\*\*\s*\S/);
  const statusAt = at(/^\*\*Status:\*\*\s*\S/);
  const criteriaAt = at(/^##\s+Acceptance criteria\s*$/);
  if (whatAt === -1) errors.push("missing a non-empty `**What to build:**` field");
  if (blockedAt === -1) errors.push("missing a non-empty `**Blocked by:**` field");
  if (statusAt === -1) errors.push("missing a non-empty `**Status:**` field");
  if (criteriaAt === -1) errors.push("missing a `## Acceptance criteria` heading");
  const order = [0, whatAt, blockedAt, statusAt, criteriaAt].filter((index) => index !== -1);
  for (let index = 1; index < order.length; index += 1) {
    const previous = order[index - 1] ?? -1;
    const current = order[index] ?? -1;
    if (current <= previous) errors.push("fields are not in contract order (title, What to build, Blocked by, Status, Acceptance criteria)");
  }

  const statusLine = lines[statusAt] ?? "";
  const status = /\*\*Status:\*\*\s*(\S+)/.exec(statusLine)?.[1] ?? "";
  if (status !== "" && !allowedStatuses.has(status)) {
    errors.push(`status "${status}" is not one of: ${statuses.join(", ")}`);
  }
  if (!lines.some((line) => /^\s*-\s+\[ \]/.test(line))) {
    errors.push("no acceptance checkbox (`- [ ]`)");
  }
  for (const [index, line] of lines.entries()) {
    if (line.includes("—")) errors.push(`line ${index + 1} contains an em dash`);
    if (line.includes("\t")) errors.push(`line ${index + 1} contains a tab character`);
  }
  return errors;
}

// --- arguments -------------------------------------------------------------

const argv = process.argv.slice(2);
const positionals: string[] = [];
const options: { status?: string; blockedBy?: string; dryRun?: boolean } = {};

for (let index = 0; index < argv.length; index += 1) {
  const raw = argv[index] ?? "";
  const equals = raw.indexOf("=");
  const flag = equals === -1 ? raw : raw.slice(0, equals);
  const inline = equals === -1 ? undefined : raw.slice(equals + 1);

  const takeValue = (): string => {
    if (inline !== undefined) {
      if (inline === "") fail(`missing value for ${flag}.\n\n${USAGE}`);
      return inline;
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      fail(`missing value for ${flag}.\n\n${USAGE}`);
    }
    index += 1;
    return next;
  };

  switch (flag) {
    case "--status":
      options.status = takeValue();
      break;
    case "--blocked-by":
      options.blockedBy = takeValue();
      break;
    case "--dry-run":
      options.dryRun = true;
      break;
    case "--help":
    case "-h":
      console.log(USAGE);
      process.exit(0);
    default:
      if (raw.startsWith("-")) fail(`unknown option ${raw}.\n\n${USAGE}`);
      positionals.push(raw);
  }
}

const feature = positionals[0];
const rawTitle = positionals.slice(1).join(" ");
if (feature === undefined || rawTitle.trim() === "") {
  fail(`a feature slug and a ticket title are required.\n\n${USAGE}`);
}
if (!/^[a-z0-9][a-z0-9-]*$/.test(feature)) {
  fail(
    `invalid feature "${feature}": use lowercase letters, digits and dashes, starting with a letter or digit.\n\n${USAGE}`,
  );
}

const status = options.status ?? "needs-triage";
if (!allowedStatuses.has(status)) {
  fail(`invalid status "${status}": must be one of: ${statuses.join(", ")}.\n\n${USAGE}`);
}

const title = cleanTitle(rawTitle);
if (title === "") fail(`a ticket title is required.\n\n${USAGE}`);
const slug = slugify(title);
if (slug === "") fail(`ticket title "${rawTitle}" produces an empty slug; use letters or digits in the title.\n\n${USAGE}`);

const blockedBy = parseBlockedBy(options.blockedBy);

const issuesDirectory = path.join(root, ".scratch", feature, "issues");
const number = highestNumber(issuesDirectory) + 1;
if (number > 99) fail(`feature "${feature}" already has a ticket 99; <NN> would no longer be two digits.`);
const name = `${String(number).padStart(2, "0")}-${slug}.md`;
const target = path.join(issuesDirectory, name);
const shownPath = path.relative(root, target);

const content = ticketContent({ number, title, status, blockedBy });
const errors = shapeErrors(content, number, name);
if (errors.length > 0) {
  fail(`generated ticket shape failed its self-check and nothing was written.\n${errors.join("\n")}`);
}

if (options.dryRun === true) {
  console.log(`issue-new: dry run, nothing written\n  path    ${shownPath}\n`);
  process.stdout.write(content);
  process.exit(0);
}

if (existsSync(target)) {
  fail(`${shownPath} already exists; refusing to overwrite it.`);
}

mkdirSync(issuesDirectory, { recursive: true });
try {
  writeFileSync(target, content, { encoding: "utf8", flag: "wx" });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === "EEXIST") {
    fail(`${shownPath} already exists; refusing to overwrite it.`);
  }
  fail(`writing ${shownPath} failed.\n${(error as Error).message}`);
}

const written = readFileSync(target, "utf8");
const writtenErrors = written === content ? shapeErrors(written, number, name) : ["written file differs from the generated content"];
if (writtenErrors.length > 0) {
  try {
    unlinkSync(target);
  } catch {
    // Best effort; the failure below still names the file.
  }
  fail(`written ticket ${shownPath} failed its self-check and was removed.\n${writtenErrors.join("\n")}`);
}

console.log(
  [
    "issue-new: created",
    `  path    ${shownPath}`,
    "",
    "Next steps:",
    "  npm run check:issues",
  ].join("\n"),
);
