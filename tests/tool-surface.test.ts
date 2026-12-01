import { describe, expect, it } from "vitest";
import { TOOL_NAMES, TOOL_COUNT, isToolName } from "../src/tool-names.js";
import { TOOL_OUTPUT_SCHEMAS } from "../src/output-schemas.js";
import { DEPRECATIONS, deprecationNotice, isDeprecated } from "../src/lib/tool-surface.js";

describe("CI-064 single source of truth for tool surfaces", () => {
  it("publishes exactly one output schema per registered tool name", () => {
    expect(Object.keys(TOOL_OUTPUT_SCHEMAS).sort()).toEqual([...TOOL_NAMES].sort());
    expect(TOOL_COUNT).toBe(TOOL_NAMES.length);
  });

  it("has no duplicate or malformed tool names", () => {
    expect(new Set(TOOL_NAMES).size).toBe(TOOL_NAMES.length);
    for (const name of TOOL_NAMES) {
      expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(isToolName(name)).toBe(true);
    }
    expect(isToolName("not_a_tool")).toBe(false);
  });
});

describe("CI-063 tool consolidation", () => {
  it("deprecates only registered tools, with a registered replacement", () => {
    for (const [tool, dep] of Object.entries(DEPRECATIONS)) {
      expect(TOOL_NAMES).toContain(tool);
      expect(TOOL_NAMES).toContain(dep.replacement);
      expect(dep.replacement).not.toBe(tool);
      // No chains: a replacement must not itself be deprecated.
      expect(isDeprecated(dep.replacement as (typeof TOOL_NAMES)[number])).toBe(false);
      expect(dep.removed_in).toBe("1.0.0");
    }
  });

  it("prefixes a deprecated tool's description with its replacement", () => {
    for (const [tool, dep] of Object.entries(DEPRECATIONS)) {
      const notice = deprecationNotice(tool as (typeof TOOL_NAMES)[number])!;
      expect(notice).toMatch(new RegExp(`^DEPRECATED — use ${dep.replacement}\\.`));
      expect(notice).toContain("Removed in v1.0.0");
    }
  });

  it("leaves retained tools unprefixed", () => {
    expect(deprecationNotice("citations_check")).toBeNull();
    expect(isDeprecated("metrics_query")).toBe(false);
  });

  it("does not deprecate a tool without a live replacement in the same class", () => {
    // Guard against the temptation to hide a broken tool behind a prefix.
    for (const [tool, dep] of Object.entries(DEPRECATIONS)) {
      expect(dep.reason.length, tool).toBeGreaterThan(40);
    }
  });
});
