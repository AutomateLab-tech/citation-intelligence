import type { Platform } from "../types.js";

export type SupportLevel = "supported" | "partial" | "unavailable" | "unverified";

export type PlatformCoverageSpec = {
  platform: Platform;
  label: string;
  official_answer_api: SupportLevel;
  official_webmaster_report: SupportLevel;
  query_attribution: SupportLevel;
  cited_url_ordering: SupportLevel;
  read_vs_cited_split: SupportLevel;
  geo_targeting: SupportLevel;
  language_targeting: SupportLevel;
  domain_filter: SupportLevel;
  caveat: string;
};

/**
 * Single source of truth for platform measurement capabilities (Part D.3).
 * Documented in `docs/coverage-matrix.md`.
 */
export const COVERAGE_MATRIX: readonly PlatformCoverageSpec[] = [
  {
    platform: "openai",
    label: "ChatGPT (OpenAI API)",
    official_answer_api: "supported",
    official_webmaster_report: "unavailable",
    query_attribution: "supported",
    cited_url_ordering: "supported",
    read_vs_cited_split: "supported",
    geo_targeting: "supported",
    language_targeting: "partial",
    domain_filter: "supported",
    caveat: "API proxy only; ChatGPT consumer UI differs in routing, memory, and personalisation.",
  },
  {
    platform: "google_search",
    label: "Google Search (GSC Gen AI + AI Overviews)",
    official_answer_api: "unavailable",
    official_webmaster_report: "partial",
    query_attribution: "unavailable",
    cited_url_ordering: "partial",
    read_vs_cited_split: "unavailable",
    geo_targeting: "partial",
    language_targeting: "partial",
    domain_filter: "unavailable",
    caveat: "GSC Gen AI report is impressions-only via CSV (no queries, no citations, no API); AI Overview/Mode citations require SERP capture.",
  },
  {
    platform: "bing",
    label: "Bing / Microsoft Copilot",
    official_answer_api: "unavailable",
    official_webmaster_report: "supported",
    query_attribution: "partial",
    cited_url_ordering: "partial",
    read_vs_cited_split: "unavailable",
    geo_targeting: "partial",
    language_targeting: "partial",
    domain_filter: "unavailable",
    caveat: "Bing AI Performance is CSV-only (no API); grounding queries are grouped phrases, not verbatim prompts.",
  },
  {
    platform: "perplexity",
    label: "Perplexity",
    official_answer_api: "supported",
    official_webmaster_report: "unavailable",
    query_attribution: "unverified",
    cited_url_ordering: "supported",
    read_vs_cited_split: "unverified",
    geo_targeting: "supported",
    language_targeting: "supported",
    domain_filter: "supported",
    caveat: "Agent API exposes citations; consulted-sources array in Agent API is unverified, so read-vs-cited is unsupported.",
  },
  {
    platform: "claude",
    label: "Anthropic / Claude",
    official_answer_api: "supported",
    official_webmaster_report: "unavailable",
    query_attribution: "supported",
    cited_url_ordering: "supported",
    read_vs_cited_split: "supported",
    geo_targeting: "supported",
    language_targeting: "partial",
    domain_filter: "supported",
    caveat: "API proxy only; web_search_tool_result_error arrives with HTTP 200 and must be treated as partial.",
  },
  {
    platform: "gemini",
    label: "Google Gemini API",
    official_answer_api: "supported",
    official_webmaster_report: "unavailable",
    query_attribution: "supported",
    cited_url_ordering: "supported",
    read_vs_cited_split: "supported",
    geo_targeting: "unavailable",
    language_targeting: "partial",
    domain_filter: "unavailable",
    caveat: "Developer API surface, distinct from consumer Google Search AI Overviews.",
  },
];
