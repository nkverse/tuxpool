/**
 * Structural and prose check of the local issue tracker.
 *
 *   node --import tsx scripts/check-issues.mts
 *
 * This is the executable form of `docs/agents/spec-contracts.md`: it reads
 * `.scratch/<feature>/`, checks the spec status and every ticket's title,
 * fields, numbering and blockers, requires an `implemented` spec once every
 * ticket is `resolved`, then checks the prose of every markdown file under
 * `.scratch/` and `docs/`, plus the root `README.md`. Fenced code is skipped by
 * the prose checks. It prints one error per violation as `path:line: message`.
 * Exit 0 when the tracker and prose match the contract, 1 when they do not.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const scratch = path.join(root, ".scratch");

/** The triage vocabulary from `docs/agents/triage-labels.md` plus the lifecycle. */
const triageStatuses = [
  "needs-triage",
  "needs-info",
  "ready-for-agent",
  "claimed",
  "ready-for-human",
  "resolved",
  "wontfix",
];

/** A shipped spec already in the tracker closes as `implemented`. */
const specStatuses = new Set([...triageStatuses, "implemented"]);
const ticketStatuses = new Set(triageStatuses);

export interface Issue {
  file: string;
  line: number;
  message: string;
}

/** Product names that keep their own lower-case spelling; a heading may open with one. */
const lowerCaseNames = new Set(["cpaa", "tuxpool"]);

/** A markdown file handed to the prose check. */
export interface SourceFile {
  path: string;
  text: string;
}

interface Field {
  value: string;
  line: number;
}

interface Ticket {
  number: number;
  file: string;
  name: string;
}

interface FeatureResult {
  name: string;
  tickets: number;
  skipped: string[];
  errors: Issue[];
}

function usage(): string {
  return [
    "usage: npm run check:issues",
    "",
    "Checks .scratch/<feature>/ against docs/agents/spec-contracts.md:",
    "  - specs carry a Status from the triage vocabulary",
    "  - tickets are named NN-slug.md, numbered contiguously from 01",
    "  - tickets have a title, What to build, Blocked by, Status and a checkbox",
    "  - a resolved ticket has every acceptance checkbox ticked",
    "  - a feature with every ticket resolved has an `implemented` spec",
    "  - blockers exist, are not the ticket itself, and are lower-numbered",
    "  - prose outside fenced code in .scratch/, docs/ and README.md carries no",
    "    em dash character and no tab character",
    "  - a heading outside fenced code starts with a capital letter",
    "",
    "Options:",
    "  -h, --help   print this message and exit 0",
  ].join("\n");
}

function error(file: string, line: number, message: string): Issue {
  return { file, line, message };
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function linesOf(file: string): Promise<string[]> {
  return (await readFile(file, "utf8")).split(/\r?\n/);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Find a named field, plain (`Status: value`) or bold (`**Status:** value`).
 * The first match wins, so a field in a later Comments section cannot shadow
 * the header.
 */
function field(name: string, lines: string[]): Field | undefined {
  const escaped = escapeRegExp(name);
  const pattern = new RegExp(
    `^\\s*(?:\\*\\*${escaped}:\\*\\*|\\*\\*${escaped}\\*\\*:|${escaped}:)\\s*(.*)$`,
    "i",
  );
  for (const [index, line] of lines.entries()) {
    const match = pattern.exec(line);
    if (match === null) continue;
    return { value: (match[1] ?? "").replace(/\*\*\s*$/, "").trim(), line: index + 1 };
  }
  return undefined;
}

interface Blockers {
  none: boolean;
  numbers: number[];
  invalid: boolean;
}

/**
 * Read a `Blocked by` value. Parenthetical ticket titles and a trailing period
 * are allowed, so `01 (Scaffold.), 03.` reads as `01, 03`.
 */
function parseBlockers(value: string): Blockers {
  const trimmed = value.trim().replace(/[.\s]+$/, "");
  if (/^none\b/i.test(trimmed)) return { none: true, numbers: [], invalid: false };
  const parts = trimmed
    .replace(/\([^)]*\)/g, " ")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length === 0) return { none: false, numbers: [], invalid: true };
  const numbers: number[] = [];
  for (const part of parts) {
    const match = /^(\d{1,3})(?:\b|$)/.exec(part);
    if (match === null) return { none: false, numbers: [], invalid: true };
    numbers.push(Number(match[1]));
  }
  return { none: false, numbers, invalid: false };
}

function checkSpec(file: string, lines: string[]): Issue[] {
  const status = field("Status", lines);
  if (status === undefined) {
    return [error(file, 1, "spec is missing a `Status:` field")];
  }
  if (!specStatuses.has(status.value)) {
    return [
      error(
        file,
        status.line,
        `status "${status.value}" is not one of: ${[...specStatuses].join(", ")}`,
      ),
    ];
  }
  return [];
}

/**
 * A spec whose tickets have all resolved has shipped its work; its status
 * must say so. A feature with no tickets yet, or with any ticket not yet
 * resolved, is left to its own status.
 */
export function checkSpecImplementation(
  specFile: string,
  specStatus: { value: string; line: number } | undefined,
  ticketStatuses: Array<string | undefined>,
): Issue[] {
  if (specStatus === undefined) return [];
  if (ticketStatuses.length === 0) return [];
  if (!ticketStatuses.every((status) => status === "resolved")) return [];
  if (specStatus.value === "implemented") return [];
  return [
    error(
      specFile,
      specStatus.line,
      `spec status "${specStatus.value}" must be "implemented" when all ${ticketStatuses.length} ticket${ticketStatuses.length === 1 ? " is" : "s are"} resolved`,
    ),
  ];
}

function checkTicket(ticket: Ticket, lines: string[], numbers: Set<number>): Issue[] {
  const issues: Issue[] = [];
  const { file } = ticket;

  const titleIndex = lines.findIndex((line) => /^#\s+\d+\s*:/.test(line));
  const title = titleIndex === -1 ? null : /^#\s+(\d+)\s*:\s*(.+)$/.exec(lines[titleIndex] ?? "");
  if (title === null) {
    issues.push(error(file, 1, "missing a `# <NN>: <title>` title"));
  } else if (Number(title[1]) !== ticket.number) {
    issues.push(
      error(
        file,
        titleIndex + 1,
        `title number ${title[1]} does not match file number ${String(ticket.number).padStart(2, "0")}`,
      ),
    );
  }

  const what = field("What to build", lines);
  const blocked = field("Blocked by", lines);
  const status = field("Status", lines);

  if (what === undefined) {
    issues.push(error(file, titleIndex === -1 ? 1 : titleIndex + 1, "missing a `What to build` field"));
  } else if (what.value === "") {
    issues.push(error(file, what.line, "`What to build` is empty"));
  }

  if (blocked === undefined) {
    issues.push(error(file, what?.line ?? 1, "missing a `Blocked by` field"));
  }

  if (status === undefined) {
    issues.push(error(file, blocked?.line ?? what?.line ?? 1, "missing a `Status:` field"));
  } else if (!ticketStatuses.has(status.value)) {
    issues.push(
      error(
        file,
        status.line,
        `status "${status.value}" is not one of: ${[...ticketStatuses].join(", ")}`,
      ),
    );
  }

  if (!lines.some((line) => /^\s*-\s+\[[ xX]\]/.test(line))) {
    issues.push(error(file, titleIndex === -1 ? 1 : titleIndex + 1, "no acceptance checkbox (`- [ ]` or `- [x]`)"));
  }

  if (status?.value === "resolved") {
    for (const [index, line] of lines.entries()) {
      if (/^\s*-\s+\[ \]/.test(line)) {
        issues.push(error(file, index + 1, "resolved ticket has an unchecked acceptance criterion"));
      }
    }
  }

  const ordered: Array<{ label: string; line: number }> = [];
  if (titleIndex !== -1) ordered.push({ label: "title", line: titleIndex + 1 });
  if (what !== undefined) ordered.push({ label: "`What to build`", line: what.line });
  if (blocked !== undefined) ordered.push({ label: "`Blocked by`", line: blocked.line });
  if (status !== undefined) ordered.push({ label: "`Status:`", line: status.line });
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (previous !== undefined && current !== undefined && current.line < previous.line) {
      issues.push(error(file, current.line, `${current.label} must come after ${previous.label}`));
      break;
    }
  }

  if (blocked !== undefined) {
    const parsed = parseBlockers(blocked.value);
    if (parsed.invalid) {
      issues.push(
        error(
          file,
          blocked.line,
          `\`Blocked by\` must be "None (can start immediately)" or a comma list of ticket numbers, got "${blocked.value}"`,
        ),
      );
    } else if (!parsed.none) {
      const reported = new Set<string>();
      for (const number of parsed.numbers) {
        let message: string | undefined;
        if (number === ticket.number) {
          message = `ticket ${String(number).padStart(2, "0")} blocks itself`;
        } else if (!numbers.has(number)) {
          message = `blocker ${String(number).padStart(2, "0")} does not exist in this feature`;
        } else if (number > ticket.number) {
          message = `blocker ${String(number).padStart(2, "0")} is higher than this ticket (${String(ticket.number).padStart(2, "0")}); blockers must be lower-numbered`;
        }
        if (message !== undefined && !reported.has(message)) {
          reported.add(message);
          issues.push(error(file, blocked.line, message));
        }
      }
    }
  }

  return issues;
}

/**
 * Check the prose of markdown files. Applied outside fenced code, the rules
 * are: no em dash character, no tab character, and an ATX heading opens with a
 * capital letter. Fenced code is skipped entirely, so a quoted line may carry
 * any of them. A heading that opens with a digit or a product name in
 * `lowerCaseNames` has no first letter to judge.
 */
export function checkProse(files: SourceFile[]): Issue[] {
  const issues: Issue[] = [];
  for (const file of files) {
    issues.push(...checkProseFile(file));
  }
  return issues;
}

function checkProseFile(file: SourceFile): Issue[] {
  const issues: Issue[] = [];
  let fenced = false;
  for (const [index, line] of file.text.split(/\r?\n/).entries()) {
    const lineNumber = index + 1;
    const fence = /^\s*(?:```|~~~)/.test(line);
    if (fence) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    if (line.includes("—")) {
      issues.push(
        error(
          file.path,
          lineNumber,
          "contains an em dash (U+2014); use a comma, a colon or a plain hyphen",
        ),
      );
    }
    if (line.includes("\t")) {
      issues.push(error(file.path, lineNumber, "contains a tab character; indent with spaces"));
    }
    const heading = /^#{1,6}\s+(\S.*)$/.exec(line);
    if (heading === null) continue;
    const text = (heading[1] ?? "").replace(/^[`*_]+/, "");
    const first = text.charAt(0);
    if (!/[a-z]/.test(first)) continue;
    const word = text.split(/\s+/)[0] ?? "";
    const name = word.replace(/[^A-Za-z0-9-]+$/, "");
    if (lowerCaseNames.has(name)) continue;
    issues.push(
      error(
        file.path,
        lineNumber,
        `heading starts with lowercase "${name}"; sentence case starts with a capital`,
      ),
    );
  }
  return issues;
}

async function checkFeature(name: string): Promise<FeatureResult> {
  const directory = path.join(scratch, name);
  const specFile = path.join(directory, "spec.md");
  const mapFile = path.join(directory, "map.md");
  const issuesDirectory = path.join(directory, "issues");
  const result: FeatureResult = { name, tickets: 0, skipped: [], errors: [] };

  let specLines: string[] | undefined;
  if (await exists(specFile)) {
    specLines = await linesOf(specFile);
    result.errors.push(...checkSpec(specFile, specLines));
  }

  if (!(await exists(issuesDirectory))) return result;

  if (!(await exists(specFile)) && !(await exists(mapFile))) {
    result.errors.push(
      error(issuesDirectory, 1, "feature has an `issues/` directory but neither `spec.md` nor `map.md`"),
    );
  }

  const entries = await readdir(issuesDirectory, { withFileTypes: true });
  const tickets: Ticket[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = /^(\d{2})-(.+)\.md$/.exec(entry.name);
    if (match === null) {
      result.errors.push(
        error(
          path.join(issuesDirectory, entry.name),
          1,
          "file inside `issues/` must be named `<NN>-<slug>.md`; move it out of `issues/` or rename it",
        ),
      );
      continue;
    }
    tickets.push({
      number: Number(match[1]),
      file: path.join(issuesDirectory, entry.name),
      name: entry.name,
    });
  }
  tickets.sort((left, right) => left.number - right.number || left.name.localeCompare(right.name));
  result.tickets = tickets.length;

  let expected = 1;
  for (const ticket of tickets) {
    if (ticket.number !== expected) {
      result.errors.push(
        error(
          ticket.file,
          1,
          `numbering gap: expected ${String(expected).padStart(2, "0")}, found ${String(ticket.number).padStart(2, "0")}`,
        ),
      );
    }
    expected = ticket.number + 1;
  }

  const numbers = new Set(tickets.map((ticket) => ticket.number));
  const ticketStatuses: Array<string | undefined> = [];
  for (const ticket of tickets) {
    const lines = await linesOf(ticket.file);
    ticketStatuses.push(field("Status", lines)?.value);
    result.errors.push(...checkTicket(ticket, lines, numbers));
  }

  if (specLines !== undefined) {
    result.errors.push(
      ...checkSpecImplementation(specFile, field("Status", specLines), ticketStatuses),
    );
  }

  return result;
}

async function features(): Promise<string[]> {
  if (!(await exists(scratch))) return [];
  const entries = await readdir(scratch, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

async function markdownUnder(directory: string): Promise<string[]> {
  const found: string[] = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await markdownUnder(target)));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      found.push(target);
    }
  }
  return found.sort();
}

async function sourcesUnder(directory: string): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  for (const file of await markdownUnder(directory)) {
    files.push({ path: file, text: await readFile(file, "utf8") });
  }
  return files;
}

/** Every markdown file the prose rules cover: `.scratch/`, `docs/` and the root README. */
async function proseSources(): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  for (const directory of [scratch, path.join(root, "docs")]) {
    if (await exists(directory)) files.push(...(await sourcesUnder(directory)));
  }
  const readme = path.join(root, "README.md");
  if (await exists(readme)) {
    files.push({ path: readme, text: await readFile(readme, "utf8") });
  }
  return files;
}

async function main(): Promise<number> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(usage());
    return 0;
  }

  if (!(await exists(scratch))) {
    console.log("no .scratch directory; nothing to check");
    return 0;
  }

  const results: FeatureResult[] = [];
  for (const name of await features()) {
    results.push(await checkFeature(name));
  }

  const errors = [
    ...results.flatMap((result) => result.errors),
    ...checkProse(await proseSources()),
  ];

  for (const result of results) {
    const count = `${result.tickets} ticket${result.tickets === 1 ? "" : "s"}`;
    console.log(`${result.name}: ${count}`);
  }
  for (const result of results) {
    for (const skipped of result.skipped) {
      console.log(`skipped: ${path.relative(root, skipped)} (not <NN>-<slug>.md)`);
    }
  }

  for (const issue of errors) {
    console.error(`${path.relative(root, issue.file)}:${issue.line}: ${issue.message}`);
  }

  return errors.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
