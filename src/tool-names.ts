/**
 * The single list of MCP tool names this server exposes.
 *
 * `src/index.ts` registers exactly these names and `src/output-schemas.ts`
 * publishes exactly one output shape per name. Both maps are typed as
 * `Record<ToolName, …>`, so adding a tool to one file without the other is a
 * compile error rather than a silent documentation bug.
 *
 * Order is the startup log order (roughly: read tools, audit tools, then the
 * newer data-layer tools).
 */
export const TOOL_NAMES = [
  "citations_check",
  "citations_predict",
  "citations_trend",
  "citations_provenance",
  "citations_evidence",
  "citations_freshness",
  "domain_am_i_cited",
  "domain_cited_for",
  "domain_cited_for_diff",
  "panel_track",
  "panel_run",
  "report_visibility",
  "report_ai_visibility",
  "competitors_compare",
  "competitors_compete",
  "competitors_canonical_set",
  "signals_ai_overview",
  "signals_answer_box",
  "signals_wikipedia",
  "signals_gsc_gap",
  "signals_bing_gap",
  "audit_sitemap",
  "audit_sitemap_map",
  "audit_crawler_access",
  "audit_schema",
  "audit_llms_txt",
  "audit_structured_data",
  "official_import",
  "official_query",
  "retrieval_eligibility",
  "sources_seen",
  "coverage_matrix",
  "referrals_import",
  "crawler_ingest",
  "metrics_query",
  "prompts_generate",
  "export_dataset",
  "cost_estimate",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export const TOOL_COUNT = TOOL_NAMES.length;

export function isToolName(value: string): value is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(value);
}
