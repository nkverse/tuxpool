/**
 * Guardrail: hand-rolled protocol identity/prefix logic outside the canonical
 * protocol package.
 *
 *   node --import tsx scripts/check-canonical.mts
 *
 * CODING_STANDARDS.md requires exit identity parsing, construction and host
 * validation to go through `packages/protocol/src/index.ts`. This check flags
 * mechanical copies of those helpers in production source: raw `vpngate:` /
 * `p2p:` prefix construction, parsing or slicing, and duplicate local
 * `isValidHostname` declarations. Human log text (`vpngate: tunnel ...`),
 * comments and URLs are allowed.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const CANONICAL_PROTOCOL_FILE = "packages/protocol/src/index.ts";

export interface Issue {
  file: string;
  line: number;
  message: string;
}

export interface SourceFile {
  path: string;
  text: string;
}

const IDENTITY_PREFIX_BASES = ["vpngate", "p2p"];
const IDENTITY_PREFIXES = IDENTITY_PREFIX_BASES.map((base) => `${base}:`);
const DUPLICATE_VALIDATOR_NAME = "isValidHostname";

const SOURCE_ROOTS = ["src", "scripts", "web/src", "packages"];
const SKIP_DIRECTORIES = new Set(["node_modules", "dist", ".wrangler", "fixtures"]);
const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/**
 * Manual integration and browser-scenario harnesses intentionally construct
 * wire payload identities without going through stored records. They are test
 * fixtures, not production code paths.
 */
const TEST_HARNESS_FILES = new Set([
  "scripts/edge-check.mts",
  "scripts/cockpit-scenario.mts",
]);

function usage(): string {
  return [
    "usage: npm run check:canonical",
    "",
    "Scans production source under src/, scripts/, web/src/ and packages/ for",
    "hand-rolled vpngate:/p2p: identity prefix handling and duplicate",
    "isValidHostname declarations outside packages/protocol/src/index.ts.",
    "",
    "Options:",
    "  -h, --help   print this message and exit 0",
  ].join("\n");
}

function normalizePath(file: string): string {
  return file.replaceAll("\\", "/").replace(/^\.\//, "");
}

function isCanonicalProtocolFile(file: string): boolean {
  const normalized = normalizePath(file);
  return normalized === CANONICAL_PROTOCOL_FILE || normalized.endsWith(`/${CANONICAL_PROTOCOL_FILE}`);
}

interface PrefixMatch {
  prefix: string;
  rest: string;
}

function matchIdentityPrefix(text: string): PrefixMatch | null {
  for (const prefix of IDENTITY_PREFIXES) {
    if (text.startsWith(prefix)) {
      return { prefix, rest: text.slice(prefix.length) };
    }
  }
  return null;
}

function looksLikeUrl(text: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text);
}

/**
 * A string or template starting with an identity prefix. A space after the
 * prefix means human log prose (`vpngate: tunnel ...`); a bare prefix or an
 * interpolated identity is raw protocol code.
 */
function isIdentityLiteral(text: string): boolean {
  const match = matchIdentityPrefix(text);
  if (match === null) return false;
  if (looksLikeUrl(text)) return false;
  if (match.rest.length > 0 && (/^\s/.test(match.rest) || match.rest.startsWith("<"))) return false;
  return true;
}

function isPrefixLiteral(text: string): boolean {
  return IDENTITY_PREFIXES.includes(text);
}

function scriptKindFor(file: string): ts.ScriptKind {
  const lower = file.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

/**
 * Audit source texts for mechanical canonical-helper violations. Pure: no
 * filesystem access, so tests can drive it with in-memory sources.
 */
export function findCanonicalViolations(files: SourceFile[]): Issue[] {
  const issues: Issue[] = [];

  for (const file of files) {
    if (isCanonicalProtocolFile(file.path)) continue;
    if (TEST_FILE.test(file.path)) continue;

    const sourceFile = ts.createSourceFile(
      file.path,
      file.text,
      ts.ScriptTarget.Latest,
      true,
      scriptKindFor(file.path),
    );

    const suppressed = new Set<number>();

    const report = (position: number, message: string): void => {
      const line = sourceFile.getLineAndCharacterOfPosition(position).line + 1;
      issues.push({ file: file.path, line, message });
    };

    const reportPrefix = (position: number, prefix: string, detail: string): void => {
      report(
        position,
        `${detail} ${prefix}; use the canonical protocol helpers in ${CANONICAL_PROTOCOL_FILE}`,
      );
    };

    const checkCall = (node: ts.CallExpression): void => {
      if (!ts.isPropertyAccessExpression(node.expression)) return;
      const method = node.expression.name.text;
      const first = node.arguments[0];
      if (first === undefined) return;

      if (method === "startsWith") {
        const text = literalText(first);
        if (text === null || !isPrefixLiteral(text)) return;
        const position = first.getStart(sourceFile);
        suppressed.add(position);
        reportPrefix(position, text, "raw identity prefix check");
        return;
      }

      if (method === "slice") {
        if (!ts.isPropertyAccessExpression(first)) return;
        if (first.name.text !== "length") return;
        const inner = first.expression;
        const text = literalText(inner);
        if (text === null || !isPrefixLiteral(text)) return;
        const position = first.getStart(sourceFile);
        suppressed.add(inner.getStart(sourceFile));
        reportPrefix(position, text, "raw identity prefix slice");
      }
    };

    const checkDuplicateValidator = (name: ts.Identifier): void => {
      if (name.text !== DUPLICATE_VALIDATOR_NAME) return;
      report(
        name.getStart(sourceFile),
        `duplicate local host validator ${DUPLICATE_VALIDATOR_NAME}; use canonical protocol host validation in ${CANONICAL_PROTOCOL_FILE}`,
      );
    };

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        checkCall(node);
      } else if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
        checkDuplicateValidator(node.name);
      } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
        checkDuplicateValidator(node.name);
      }

      const text = literalText(node);
      if (text !== null) {
        const position = node.getStart(sourceFile);
        if (!suppressed.has(position) && isIdentityLiteral(text)) {
          const match = matchIdentityPrefix(text);
          if (match !== null) {
            reportPrefix(position, match.prefix, "hand-rolled identity literal");
          }
        }
      } else if (ts.isTemplateExpression(node)) {
        const position = node.getStart(sourceFile);
        const head = node.head.text;
        if (!suppressed.has(position) && isIdentityLiteral(head)) {
          const match = matchIdentityPrefix(head);
          if (match !== null) {
            reportPrefix(position, match.prefix, "hand-rolled identity template");
          }
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
  }

  return issues;
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function sourcePathsUnder(directory: string): Promise<string[]> {
  const found: string[] = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name)) continue;
      found.push(...(await sourcePathsUnder(target)));
    } else if (entry.isFile() && SOURCE_EXTENSION.test(entry.name) && !TEST_FILE.test(entry.name)) {
      found.push(target);
    }
  }
  return found;
}

async function productionSources(): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  for (const sourceRoot of SOURCE_ROOTS) {
    const directory = path.join(root, sourceRoot);
    if (!(await exists(directory))) continue;
    for (const full of await sourcePathsUnder(directory)) {
      const relative = normalizePath(path.relative(root, full));
      if (TEST_HARNESS_FILES.has(relative)) continue;
      files.push({ path: relative, text: await readFile(full, "utf8") });
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

async function main(): Promise<number> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(usage());
    return 0;
  }

  const issues = findCanonicalViolations(await productionSources());
  for (const issue of issues) {
    console.error(`${issue.file}:${issue.line}: ${issue.message}`);
  }
  return issues.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
