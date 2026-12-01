import type { ToolName } from "../tool-names.js";

/**
 * Tool-surface consolidation (CI-063).
 *
 * v0.13.0 stops growing the surface and starts shrinking it. A tool listed
 * here still works, but its description is prefixed with "DEPRECATED", names
 * the replacement, and the registry check fails if that replacement does not
 * exist. Removal is scheduled for v1.0.0 — deleting now would break callers
 * who have not migrated.
 *
 * Rules enforced by `scripts/check-tool-registry.mjs`:
 * - every key is a registered tool;
 * - every replacement is a registered tool;
 * - no replacement is itself deprecated (no chains);
 * - a deprecated tool never names itself.
 */
export type Deprecation = {
  replacement: ToolName;
  /** One sentence: why the replacement covers the question. */
  reason: string;
  /** Version that removes the tool. Fixed by the execution plan. */
  removed_in: "1.0.0";
};

export const DEPRECATIONS: Partial<Record<ToolName, Deprecation>> = {
  report_visibility: {
    replacement: "report_ai_visibility",
    reason:
      "the old report blended reported, observed and estimated signals into one visibility score; report_ai_visibility keeps the layers separate and labels every figure",
    removed_in: "1.0.0",
  },
  official_query: {
    replacement: "metrics_query",
    reason:
      "metrics_query reads the same reported (L1) store with the same provenance envelope and adds grouping, so one read API replaces both",
    removed_in: "1.0.0",
  },
};

export function isDeprecated(name: ToolName): boolean {
  return name in DEPRECATIONS;
}

/** Prefix applied to a deprecated tool's description at registration time. */
export function deprecationNotice(name: ToolName): string | null {
  const dep = DEPRECATIONS[name];
  if (!dep) return null;
  return `DEPRECATED — use ${dep.replacement}. ${dep.reason[0]!.toUpperCase()}${dep.reason.slice(1)}. Removed in v${dep.removed_in}.`;
}
