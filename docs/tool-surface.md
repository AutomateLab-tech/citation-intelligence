# Tool surface

The registered tool list lives in `src/tool-names.ts`. `src/index.ts` registers
exactly those names and `src/output-schemas.ts` publishes exactly one output
schema per name; both are typed as `Record<ToolName, …>`, so a tool added to one
file without the other fails the build. `npm run check:registry` re-checks the
same invariants from the outside for CI.

## Current count

38 tools. One table in `src/index.ts` defines name, description, input schema
and handler; the output shape comes from the registry. There is no second
hand-maintained list, and the startup log prints `TOOL_NAMES` rather than a
copy.

## Deprecations (CI-063)

v0.13.0 starts shrinking the surface rather than growing it. A deprecated tool
still works, its description is prefixed with `DEPRECATED — use <replacement>`,
and removal is scheduled for v1.0.0. Deleting the names now would break callers
who have not migrated.

| Deprecated | Replacement | Why |
|---|---|---|
| `report_visibility` | `report_ai_visibility` | the old report blended reported, observed and estimated signals into one score; the replacement keeps the layers separate and labels every figure |
| `official_query` | `metrics_query` | `metrics_query` reads the same reported store with the same provenance envelope and adds grouping |

Rules enforced by `scripts/check-tool-registry.mjs`:

- every deprecated tool names a registered replacement;
- no replacement is itself deprecated (no chains);
- a tool never names itself;
- the registration loop applies `deprecationNotice()`.

The full consolidation to roughly 14 public tools is the v1.0.0 breaking
release, per the execution plan. v0.13.0 ships the mechanism and the first two
deprecations; it does not silently rename anything.

## Progressive disclosure

Bulk output schemas are not inlined into tool descriptions. Every tool
advertises its shape through the standard MCP `outputSchema` field in
`tools/list`, which clients fetch once. Descriptions stay one paragraph and name
the question the tool answers.

## Adding a tool

1. Add the name to `TOOL_NAMES` in `src/tool-names.ts`.
2. Add the output shape to `TOOL_OUTPUT_SCHEMAS` in `src/output-schemas.ts`.
3. Add the definition to `TOOLS` in `src/index.ts` (description, input schema,
   annotations, handler).
4. Run `npm run typecheck`, `npm test`, `npm run check:registry`.

Skipping step 1 or 2 is a compile error, not a documentation bug.
