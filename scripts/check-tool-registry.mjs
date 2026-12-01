#!/usr/bin/env node
// Tool-surface drift check (CI-002 / CI-063 / CI-064).
//
// TypeScript already enforces most of this (`Record<ToolName, …>` in both
// `src/index.ts` and `src/output-schemas.ts`), but CI must fail loudly and
// explain *what* drifted, including for reviewers who only read the log.
//
// Checks:
//  1. tool-names.ts, index.ts (TOOLS) and output-schemas.ts (TOOL_OUTPUT_SCHEMAS)
//     declare the same tool names — one source of truth, no hand-maintained list.
//  2. every deprecated tool names a replacement that exists;
//  3. no replacement is itself deprecated (no chains);
//  4. a tool never names itself as its replacement;
//  5. the registration loop applies `deprecationNotice` (otherwise the prefix
//     is declared but never shown to a model).

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "..", "src");

// Normalise line endings: the multi-line patterns below anchor on `\n`, and a
// CRLF checkout (Windows, `core.autocrlf`) would otherwise match nothing and
// silently report zero deprecations instead of failing.
const sources = await Promise.all([
  readFile(join(srcDir, "tool-names.ts"), "utf8"),
  readFile(join(srcDir, "index.ts"), "utf8"),
  readFile(join(srcDir, "output-schemas.ts"), "utf8"),
  readFile(join(srcDir, "lib", "tool-surface.ts"), "utf8"),
]);
const [toolNames, index, schemas, surface] = sources.map((s) => s.replace(/\r\n/g, "\n"));

function block(source, start, end, label) {
  const from = source.indexOf(start);
  if (from === -1) {
    console.error(`check-tool-registry: could not locate ${label}`);
    process.exit(1);
  }
  const to = source.indexOf(end, from + start.length);
  if (to === -1) {
    console.error(`check-tool-registry: unterminated ${label}`);
    process.exit(1);
  }
  return source.slice(from + start.length, to);
}

function keyed(source, start, end, label) {
  return [...block(source, start, end, label).matchAll(/^ {2}([a-z][a-z0-9_]*): \{/gm)].map(
    (m) => m[1],
  );
}

const declared = [...block(toolNames, "export const TOOL_NAMES = [", "] as const;", "TOOL_NAMES").matchAll(/"([^"]+)"/g)].map(
  (m) => m[1],
);
const registered = keyed(index, "const TOOLS: Record<ToolName, ToolDefinition> = {", "\n};", "TOOLS table");
const published = [
  ...block(
    schemas,
    "export const TOOL_OUTPUT_SCHEMAS: Record<ToolName, z.ZodRawShape> = {",
    "\n};",
    "TOOL_OUTPUT_SCHEMAS",
  ).matchAll(/^ {2}([a-z][a-z0-9_]*): /gm),
].map((m) => m[1]);

const deprecationsBlock = block(
  surface,
  "export const DEPRECATIONS: Partial<Record<ToolName, Deprecation>> = {",
  "\n};",
  "DEPRECATIONS",
);
const deprecations = new Map();
for (const m of deprecationsBlock.matchAll(
  /^ {2}([a-z][a-z0-9_]*): \{\n(?:.*?\n)*? {4}replacement: "([^"]+)",/gm,
)) {
  deprecations.set(m[1], m[2]);
}

const problems = [];

// A parse that quietly finds nothing is worse than no check at all.
const deprecationKeys = [...deprecationsBlock.matchAll(/^ {2}[a-z][a-z0-9_]*: \{/gm)].length;
if (deprecationKeys !== deprecations.size) {
  problems.push(
    `DEPRECATIONS: parsed ${deprecations.size} of ${deprecationKeys} entries — the \`replacement\` field must stay on the first line of each entry`,
  );
}

function diff(label, actual, expected) {
  const missing = expected.filter((n) => !actual.includes(n));
  const extra = actual.filter((n) => !expected.includes(n));
  if (missing.length) problems.push(`${label}: missing ${missing.join(", ")}`);
  if (extra.length) problems.push(`${label}: unexpected ${extra.join(", ")}`);
}

const dupes = (list) => list.filter((n, i) => list.indexOf(n) !== i);
for (const [label, list] of [
  ["TOOL_NAMES", declared],
  ["TOOLS", registered],
  ["TOOL_OUTPUT_SCHEMAS", published],
]) {
  const d = dupes(list);
  if (d.length) problems.push(`${label}: duplicate entries ${[...new Set(d)].join(", ")}`);
}

diff("TOOLS vs TOOL_NAMES", registered, declared);
diff("TOOL_OUTPUT_SCHEMAS vs TOOL_NAMES", published, declared);

for (const [tool, replacement] of deprecations) {
  if (!declared.includes(tool)) problems.push(`DEPRECATIONS: '${tool}' is not a registered tool`);
  if (tool === replacement) problems.push(`DEPRECATIONS: '${tool}' names itself as its replacement`);
  if (!declared.includes(replacement)) {
    problems.push(`DEPRECATIONS: '${tool}' names unknown replacement '${replacement}'`);
  }
  if (deprecations.has(replacement)) {
    problems.push(`DEPRECATIONS: '${tool}' → '${replacement}' is a deprecation chain`);
  }
}

if (!/deprecationNotice\(name\)/.test(index)) {
  problems.push("index.ts: the registration loop does not apply deprecationNotice()");
}
if (/^ {4}tools: \[/m.test(index)) {
  problems.push("index.ts: hand-maintained `tools: [...]` list is back — log TOOL_NAMES instead");
}

if (problems.length > 0) {
  console.error("check-tool-registry: FAILED");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

console.log(
  `check-tool-registry: ${declared.length} tools agree across tool-names, TOOLS and TOOL_OUTPUT_SCHEMAS ` +
    `(${deprecations.size} deprecated with named replacements)`,
);
