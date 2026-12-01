#!/usr/bin/env node
// Fails when the tool registry and the startup tool list disagree.
//
// Two hand-maintained lists exist in src/index.ts: the `server.registerTool`
// calls, and the `tools: [...]` array logged at startup. Adding a tool to one
// and not the other is a silent documentation bug. This check makes it loud.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const indexPath = join(here, "..", "src", "index.ts");

const source = await readFile(indexPath, "utf8");

const registered = new Set(
  [...source.matchAll(/server\.registerTool\(\s*"([^"]+)"/g)].map((m) => m[1]),
);

const listStart = source.lastIndexOf("tools: [");
const listEnd = source.indexOf("]", listStart);
if (listStart === -1 || listEnd === -1) {
  console.error("check-tool-registry: could not locate the startup `tools: [...]` list");
  process.exit(1);
}

const listed = new Set(
  [...source.slice(listStart, listEnd).matchAll(/"([^"]+)"/g)].map((m) => m[1]),
);

const missingFromList = [...registered].filter((n) => !listed.has(n));
const listWithoutTool = [...listed].filter((n) => !registered.has(n));

const problems = [];
if (registered.size === 0) problems.push("no server.registerTool calls found");
if (missingFromList.length) {
  problems.push(`registered but missing from the startup list: ${missingFromList.join(", ")}`);
}
if (listWithoutTool.length) {
  problems.push(`listed but not registered: ${listWithoutTool.join(", ")}`);
}

if (problems.length) {
  for (const problem of problems) console.error(`check-tool-registry: ${problem}`);
  process.exit(1);
}

console.log(`check-tool-registry: ${registered.size} tools, registry and startup list agree`);
