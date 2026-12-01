#!/usr/bin/env node
// Citation Intelligence MCP - entrypoint.
// All logging goes to stderr. stdout is reserved for JSON-RPC transport.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

// Read version from package.json at runtime so the handshake string and
// the npm-published version never drift. dist/index.js sits at <pkg>/dist/.
const SERVER_VERSION: string = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"),
    "utf8",
  ),
).version;

import {
  checkCitations,
  checkCitationsInputSchema,
} from "./tools/check-citations.js";
import { amICited, amICitedInputSchema } from "./tools/am-i-cited.js";
import { aiOverview, aiOverviewInputSchema } from "./tools/ai-overview.js";
import { citedFor, citedForInputSchema } from "./tools/cited-for.js";
import {
  predictCitation,
  predictCitationInputSchema,
} from "./tools/predict-citation.js";
import { trackQueries, trackQueriesInputSchema } from "./tools/track-queries.js";
import { runPanel, runPanelInputSchema } from "./tools/run-panel.js";
import { visibilityReport, visibilityReportInputSchema } from "./tools/visibility-report.js";
import { citationTrend, citationTrendInputSchema } from "./tools/citation-trend.js";
import { compareDomains, compareDomainsInputSchema } from "./tools/compare-domains.js";
import { wikipediaMentions, wikipediaMentionsInputSchema } from "./tools/wikipedia-mentions.js";
import { auditSitemap, auditSitemapInputSchema } from "./tools/audit-sitemap.js";
import { gscCitationGap, gscCitationGapInputSchema } from "./tools/gsc-citation-gap.js";
import { bingCitationGap, bingCitationGapInputSchema } from "./tools/bing-citation-gap.js";
import { competeForQuery, competeForQueryInputSchema } from "./tools/compete-for-query.js";
import { citationFreshnessScore, citationFreshnessScoreInputSchema } from "./tools/citation-freshness-score.js";
import { citedForDiff, citedForDiffInputSchema } from "./tools/cited-for-diff.js";
import { schemaAudit, schemaAuditInputSchema } from "./tools/schema-audit.js";
import { llmsTxtGenerator, llmsTxtGeneratorInputSchema } from "./tools/llms-txt-generator.js";
import { answerBoxPosition, answerBoxPositionInputSchema } from "./tools/answer-box-position.js";
import { citationProvenance, citationProvenanceInputSchema } from "./tools/citation-provenance.js";
import { citationEvidence, citationEvidenceInputSchema } from "./tools/citation-evidence.js";
import { crawlerAccessAudit, crawlerAccessAuditInputSchema } from "./tools/crawler-access-audit.js";
import { sitemapCitationMap, sitemapCitationMapInputSchema } from "./tools/sitemap-citation-map.js";
import { canonicalCompetitorSet, canonicalCompetitorSetInputSchema } from "./tools/canonical-competitor-set.js";
import { structuredDataRepair, structuredDataRepairInputSchema } from "./tools/structured-data-repair.js";
import { officialImport, officialImportInputSchema } from "./tools/official-import.js";
import { officialQuery, officialQueryInputSchema } from "./tools/official-query.js";
import { retrievalEligibility, retrievalEligibilityInputSchema } from "./tools/retrieval-eligibility.js";
import { sourcesSeen, sourcesSeenInputSchema } from "./tools/sources-seen.js";
import { coverageMatrix, coverageMatrixInputSchema } from "./tools/coverage-matrix.js";
import { referralsImport, referralsImportInputSchema } from "./tools/referrals-import.js";
import { crawlerIngest, crawlerIngestInputSchema } from "./tools/crawler-ingest.js";
import { metricsQuery, metricsQueryInputSchema } from "./tools/metrics-query.js";
import { promptsGenerate, promptsGenerateInputSchema } from "./tools/prompts-generate.js";
import { registerPrompts } from "./prompts.js";
import { registerResources } from "./resources.js";
import { ToolFetchError } from "./lib/fetch.js";
import { log } from "./lib/log.js";
import { logModelHealth } from "./lib/models.js";
import type { ToolError } from "./types.js";
import {
  checkCitationsOutputShape,
  amICitedOutputShape,
  aiOverviewOutputShape,
  citedForOutputShape,
  predictCitationOutputShape,
  trackQueriesOutputShape,
  runPanelOutputShape,
  visibilityReportOutputShape,
  citationTrendOutputShape,
  compareDomainsOutputShape,
  wikipediaMentionsOutputShape,
  auditSitemapOutputShape,
  competeForQueryOutputShape,
  citationFreshnessScoreOutputShape,
  citedForDiffOutputShape,
  gscCitationGapOutputShape,
  bingCitationGapOutputShape,
  schemaAuditOutputShape,
  llmsTxtGeneratorOutputShape,
  answerBoxPositionOutputShape,
  citationProvenanceOutputShape,
  citationEvidenceOutputShape,
  crawlerAccessAuditOutputShape,
  sitemapCitationMapOutputShape,
  canonicalCompetitorSetOutputShape,
  structuredDataRepairOutputShape,
} from "./output-schemas.js";

const server = new McpServer({
  name: "@automatelab/citation-intelligence",
  version: SERVER_VERSION,
});

type ToolResponse = {
  content: [{ type: "text"; text: string }];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function toolError(err: ToolError): ToolResponse {
  return {
    content: [{ type: "text", text: JSON.stringify(err, null, 2) }],
    isError: true,
  };
}

function wrapHandler<T>(handler: () => Promise<T>): Promise<ToolResponse> {
  return handler()
    .then((result): ToolResponse => ({
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result as unknown as Record<string, unknown>,
    }))
    .catch((err: unknown): ToolResponse => {
      if (err instanceof ToolFetchError) {
        log.warn("tool returned ToolFetchError", err.toolError);
        return toolError(err.toolError);
      }
      const message = err instanceof Error ? err.message : String(err);
      log.error("unhandled tool exception", { message });
      return toolError({ type: "fetch_error", url: "", message });
    });
}

server.registerTool(
  "citations_check",
  {
    description:
      "Return URLs cited by an AI engine (Perplexity, Claude, ChatGPT, Gemini, or Bing) for a query. Use this when an agent or user wants to see what sources an AI search engine grounds answers on. Requires at least one engine API key; auto-picks the first available.",
    inputSchema: checkCitationsInputSchema,
    outputSchema: checkCitationsOutputShape,
    annotations: {
      title: "Check AI engine citations",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => checkCitations(args)),
);

server.registerTool(
  "domain_am_i_cited",
  {
    description:
      "Check whether a domain is cited by an AI engine across a cluster of queries. Returns per-query presence, rank, and a citation-rate summary. Use to measure visibility for a brand, product, or content site in AI search.",
    inputSchema: amICitedInputSchema,
    outputSchema: amICitedOutputShape,
    annotations: {
      title: "Check domain citation presence",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => amICited(args)),
);

server.registerTool(
  "signals_ai_overview",
  {
    description:
      "Check whether Google shows an AI Overview for a query, and which URLs it cites. Uses SerpAPI (free tier: 100/month). Set SERPAPI_KEY.",
    inputSchema: aiOverviewInputSchema,
    outputSchema: aiOverviewOutputShape,
    annotations: {
      title: "Check Google AI Overview presence",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => aiOverview(args)),
);

server.registerTool(
  "domain_cited_for",
  {
    description:
      "List queries that the given domain has been cited for, served from the local cache. Build up a corpus by calling check_citations or am_i_cited first; cited_for queries it without spending API budget.",
    inputSchema: citedForInputSchema,
    outputSchema: citedForOutputShape,
    annotations: {
      title: "List cached queries domain was cited for",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => citedFor(args)),
);

server.registerTool(
  "citations_predict",
  {
    description:
      "Score citation likelihood for a URL from public signals (Wikipedia link presence, schema.org markup, /llms.txt, GitHub and Reddit references, canonical hygiene, HTTPS). No LLM fired - all heuristic. Returns 0-100 score, grade, signal breakdown, and ranked fixes.",
    inputSchema: predictCitationInputSchema,
    outputSchema: predictCitationOutputShape,
    annotations: {
      title: "Predict citation likelihood for a URL",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => predictCitation(args)),
);

server.registerTool(
  "panel_track",
  {
    description:
      "Save, load, or list named query panels. A panel is a persisted set of queries you want to monitor over time (e.g. editorial-watchlist). Use action=save with queries[] to create, action=load to read, action=list to enumerate. Panels live under <config>/panels/<name>.json.",
    inputSchema: trackQueriesInputSchema,
    outputSchema: trackQueriesOutputShape,
    annotations: {
      title: "Save or load a query panel",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => trackQueries(args)),
);

server.registerTool(
  "panel_run",
  {
    description:
      "Run a saved panel through am_i_cited and append a timestamped snapshot. Side effects: makes external API calls to the configured AI engine (costs API quota); writes one snapshot file to disk at <config>/snapshots/<panel>/<iso>.json. Requires at least one engine API key (same as am_i_cited). Returns per-query citation presence and a citation_rate summary for the run. Use panel_track to create a panel first; use citations_trend to read the accumulated trend after multiple runs.",
    inputSchema: runPanelInputSchema,
    outputSchema: runPanelOutputShape,
    annotations: {
      title: "Run panel and save snapshot",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => runPanel(args)),
);

server.registerTool(
  "report_visibility",
  {
    description:
      "Turnkey AI visibility report for a domain across a query set. Composes check_citations over every query (or a saved panel) and returns the metrics AI-visibility trackers sell as a dashboard, in one call: mention frequency (citation_rate), share_of_voice vs competitors, average rank when cited, and brand sentiment from the answer text. Side effects: one check_citations call per query (costs API quota for uncached queries; cached queries are free). Returns structured summary + top_domains + per_query, plus a rendered Markdown report (include_markdown=true) suitable for a public page. Provide queries[] or a panel name. Same engine selection as check_citations.",
    inputSchema: visibilityReportInputSchema,
    outputSchema: visibilityReportOutputShape,
    annotations: {
      title: "AI visibility report",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => visibilityReport(args)),
);

server.registerTool(
  "citations_trend",
  {
    description:
      "Report citation rate over time for a panel from stored snapshots. Read-only; cache-only — makes no API calls to any AI engine and costs no API quota. Reads snapshot files from <config>/snapshots/<panel>/. Returns: snapshots[] (one entry per panel_run invocation, each with timestamp and citation_rate), plus per-query deltas (gained/lost/unchanged) comparing first vs last snapshot. Returns an empty series when no snapshots exist yet. No auth required. No rate limits. Use panel_run to accumulate snapshots first; use since to restrict the time window.",
    inputSchema: citationTrendInputSchema,
    outputSchema: citationTrendOutputShape,
    annotations: {
      title: "Report citation trend over time",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => citationTrend(args)),
);

server.registerTool(
  "competitors_compare",
  {
    description:
      "Run predict_citation on 2-10 URLs and return a side-by-side signal table plus a list of signals where the URLs diverge. Use to compare your URL to top-cited competitors for the same query.",
    inputSchema: compareDomainsInputSchema,
    outputSchema: compareDomainsOutputShape,
    annotations: {
      title: "Compare citation signals across URLs",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => compareDomains(args)),
);

server.registerTool(
  "signals_wikipedia",
  {
    description:
      "List Wikipedia articles that reference the given domain. Read-only. One HTTPS GET to the Wikipedia API (en.wikipedia.org/w/api.php?action=query&list=exturlusage). No auth required; no API keys; no rate limits beyond Wikipedia's public API fair-use policy (~1 request/second). Returns article titles and URLs. Wikipedia backlinks are the highest-lift signal for LLM training corpora — a domain cited from Wikipedia is far more likely to appear in AI training data and citation pools. Use lang to query non-English Wikipedias.",
    inputSchema: wikipediaMentionsInputSchema,
    outputSchema: wikipediaMentionsOutputShape,
    annotations: {
      title: "Find Wikipedia articles citing a domain",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => wikipediaMentions(args)),
);

server.registerTool(
  "audit_sitemap",
  {
    description:
      "Fetch a sitemap.xml (or sitemap index) and run predict_citation on every URL. Returns results sorted worst-score-first. Surfaces systemic issues across a whole site in one pass. Zero engine keys needed.",
    inputSchema: auditSitemapInputSchema,
    outputSchema: auditSitemapOutputShape,
    annotations: {
      title: "Audit all URLs in a sitemap",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => auditSitemap(args)),
);

server.registerTool(
  "competitors_compete",
  {
    description:
      "End-to-end competitive snapshot for a single query. Calls check_citations to get the cited URLs, then runs compare_domains on your_url vs the top cited competitors. Returns your score, the average competitor score, and the gap.",
    inputSchema: competeForQueryInputSchema,
    outputSchema: competeForQueryOutputShape,
    annotations: {
      title: "Competitive citation snapshot for a query",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => competeForQuery(args)),
);

server.registerTool(
  "citations_freshness",
  {
    description:
      "Score how recent the pages cited for a query are. Calls check_citations, then collects dateModified for each cited URL, returns a 0-100 recency_score (halflife=365d) plus per-URL freshness bucket (fresh/current/stale/ancient/unknown). Surfaces queries where AI cites old content - opportunity to ship fresher.",
    inputSchema: citationFreshnessScoreInputSchema,
    outputSchema: citationFreshnessScoreOutputShape,
    annotations: {
      title: "Score freshness of AI-cited pages",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => citationFreshnessScore(args)),
);

server.registerTool(
  "domain_cited_for_diff",
  {
    description:
      "Diff cited_for between two time windows for a domain. Returns queries gained (cited now, not before baseline_until) and queries lost (cited before, not since current_since). Cache-only, no API spend. Use to track citation drift over time after publishing or migrating content.",
    inputSchema: citedForDiffInputSchema,
    outputSchema: citedForDiffOutputShape,
    annotations: {
      title: "Diff citation changes between time windows",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => citedForDiff(args)),
);

server.registerTool(
  "signals_gsc_gap",
  {
    description:
      "Join Google Search Console performance with am_i_cited per query. Surfaces queries where the domain ranks well in Google but is not cited in AI - the closest editorial wins. Requires GCP service account creds (credentials_path or GOOGLE_APPLICATION_CREDENTIALS env).",
    inputSchema: gscCitationGapInputSchema,
    outputSchema: gscCitationGapOutputShape,
    annotations: {
      title: "Find GSC queries not cited by AI",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => gscCitationGap(args)),
);

server.registerTool(
  "signals_bing_gap",
  {
    description:
      "Join Bing Webmaster Tools query stats with am_i_cited per query. Surfaces queries where the domain ranks well in Bing but is not cited in AI - the closest editorial wins. Bing's index backs Copilot/ChatGPT/Perplexity grounding, so a Bing rank gap is an LLM-citation gap. Requires BING_WEBMASTER_API_KEY (Bing Webmaster Tools -> Settings -> API Access).",
    inputSchema: bingCitationGapInputSchema,
    outputSchema: bingCitationGapOutputShape,
    annotations: {
      title: "Find Bing queries not cited by AI",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => bingCitationGap(args)),
);

server.registerTool(
  "audit_schema",
  {
    description:
      "Deep schema.org validation for a URL. Parses every JSON-LD block and microdata node, checks required fields per @type (Article needs headline+author+datePublished, FAQPage needs mainEntity, HowTo needs step, etc.), and flags missing fields and malformed JSON-LD. Returns issues list and a valid/invalid verdict. Use to fix structured-data bugs that predict_citation flags but can't explain.",
    inputSchema: schemaAuditInputSchema,
    outputSchema: schemaAuditOutputShape,
    annotations: {
      title: "Audit schema.org structured data",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => schemaAudit(args)),
);

server.registerTool(
  "audit_llms_txt",
  {
    description:
      "Generate an llms.txt file (https://llmstxt.org spec) from a sitemap. Parses sitemap.xml + nested indexes, groups URLs by top-level path, and emits a Markdown document with H1+description+sectioned link lists. Set fetch_titles=true to pull <title> per URL (slower, richer output).",
    inputSchema: llmsTxtGeneratorInputSchema,
    outputSchema: llmsTxtGeneratorOutputShape,
    annotations: {
      title: "Generate llms.txt from sitemap",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => llmsTxtGenerator(args)),
);

server.registerTool(
  "signals_answer_box",
  {
    description:
      "Locate where each cited URL appears in the AI's raw answer text. Calls check_citations, finds the first mention of each citation's URL (or hostname) in raw_answer, and bins by char position into early/middle/late thirds. Surfaces whether your URL is cited up-front or buried near the end. Returns 'unknown' for engines without raw_answer (Bing, Brave).",
    inputSchema: answerBoxPositionInputSchema,
    outputSchema: answerBoxPositionOutputShape,
    annotations: {
      title: "Locate citation positions in AI answer",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => answerBoxPosition(args)),
);

server.registerTool(
  "citations_provenance",
  {
    description:
      "Fan a query out across multiple AI engines and report per-URL cross-engine consensus. Returns each unique cited URL with the list of engines that cited it, plus a consensus_urls list (URLs cited by ALL engines). High engine_count = strong cross-engine citation signal; engine_count=1 = engine-specific.",
    inputSchema: citationProvenanceInputSchema,
    outputSchema: citationProvenanceOutputShape,
    annotations: {
      title: "Cross-engine citation provenance",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => citationProvenance(args)),
);

server.registerTool(
  "citations_evidence",
  {
    description:
      "Extract the cited snippet from the AI engine's raw answer for each citation. Calls check_citations, then for each returned URL finds the first mention in raw_answer and returns a context window plus the nearest quoted span or containing sentence. Use to see *why* an engine cited a URL, not just *that* it did. Returns 'not found' for engines without raw_answer (Bing, Brave).",
    inputSchema: citationEvidenceInputSchema,
    outputSchema: citationEvidenceOutputShape,
    annotations: {
      title: "Extract citation evidence from AI answer",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => citationEvidence(args)),
);

server.registerTool(
  "audit_crawler_access",
  {
    description:
      "Verify that major AI crawlers (GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, CCBot, Google-Extended, Applebot-Extended, Bytespider, Meta-ExternalAgent, plus real-time fetch UAs) can fetch a URL. Parses robots.txt and does a live GET with each bot's User-Agent. Surfaces robots.txt blocks AND UA-based gating that breaks AI citation.",
    inputSchema: crawlerAccessAuditInputSchema,
    outputSchema: crawlerAccessAuditOutputShape,
    annotations: {
      title: "Audit AI crawler access to a URL",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => crawlerAccessAudit(args)),
);

server.registerTool(
  "audit_sitemap_map",
  {
    description:
      "Cross-reference a sitemap with the citation cache. For each sitemap URL, reports whether it appears in cached citations (and how many queries/engines cited it). Inverse of audit_sitemap: not 'how citable is each URL', but 'has each URL actually been cited yet'. Cache must be primed via check_citations or run_panel first.",
    inputSchema: sitemapCitationMapInputSchema,
    outputSchema: sitemapCitationMapOutputShape,
    annotations: {
      title: "Map sitemap URLs against citation cache",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => sitemapCitationMap(args)),
);

server.registerTool(
  "competitors_canonical_set",
  {
    description:
      "Fan a query across engines and aggregate citations by registered domain (not URL). Returns top competitor domains ranked by cross-engine consensus, with per-engine breakdown and top URLs per domain. Use to identify the canonical competitor set for a query - the domains every engine treats as authoritative.",
    inputSchema: canonicalCompetitorSetInputSchema,
    outputSchema: canonicalCompetitorSetOutputShape,
    annotations: {
      title: "Identify canonical competitor domains for a query",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => canonicalCompetitorSet(args)),
);

server.registerTool(
  "audit_structured_data",
  {
    description:
      "Suggest missing JSON-LD additions for a URL. Fetches the page, detects existing schema types, and returns ready-to-paste templates for types that are missing but signalled by page content (BlogPosting from og:type=article or bylines, FAQPage from Q&A pairs, HowTo from numbered steps, BreadcrumbList from nested paths, Organization on homepages). Templates are pre-filled from page metadata where possible; fields marked FILL: require manual completion.",
    inputSchema: structuredDataRepairInputSchema,
    outputSchema: structuredDataRepairOutputShape,
    annotations: {
      title: "Suggest missing JSON-LD for a URL",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => structuredDataRepair(args)),
);

server.registerTool(
  "official_import",
  {
    description:
      "Import official platform CSV exports (Bing AI Performance or GSC Generative AI report) into the reported-metrics store. Idempotent across re-imports.",
    inputSchema: officialImportInputSchema,
    annotations: {
      title: "Import official AI performance CSV",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => officialImport(args)),
);

server.registerTool(
  "official_query",
  {
    description:
      "Query imported official platform metrics (data_class='reported') with explicit platform caveats. Refuses citations queries for google_search.",
    inputSchema: officialQueryInputSchema,
    annotations: {
      title: "Query official reported metrics",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => officialQuery(args)),
);

server.registerTool(
  "retrieval_eligibility",
  {
    description:
      "Compute read-but-not-cited rate per platform from stored runs. Refuses platforms without a verified retrieval set.",
    inputSchema: retrievalEligibilityInputSchema,
    annotations: {
      title: "Compute retrieval eligibility (read vs cited)",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => retrievalEligibility(args)),
);

server.registerTool(
  "sources_seen",
  {
    description:
      "List consulted (read) URLs by run, ordered by rank and annotated with whether each URL was cited.",
    inputSchema: sourcesSeenInputSchema,
    annotations: {
      title: "List consulted sources by run",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => sourcesSeen(args)),
);

server.registerTool(
  "coverage_matrix",
  {
    description:
      "Return the platform capability matrix and current layer configuration status (reports unconfigured layers as 'not configured', never zero).",
    inputSchema: coverageMatrixInputSchema,
    annotations: {
      title: "Show platform coverage matrix",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => coverageMatrix(args)),
);

server.registerTool(
  "referrals_import",
  {
    description:
      "Import referral analytics CSV (GA4 Traffic acquisition export or any date,source,sessions CSV) into the L4 store. Classifies AI referral sources (ChatGPT, Perplexity, Gemini, Copilot, Claude); non-AI referrers land in 'other' and are counted; unattributed traffic is reported separately and never merged into 'direct'. Idempotent across re-imports.",
    inputSchema: referralsImportInputSchema,
    annotations: {
      title: "Import referral analytics CSV (L4)",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => referralsImport(args)),
);

server.registerTool(
  "crawler_ingest",
  {
    description:
      "Import nginx/Apache combined access logs or Cloudflare CSV exports into the L5 crawler store. Matches AI bot user agents, then verifies hit IPs against published range files; bot_verified is true only on an IP match and never assumed when a range file is missing.",
    inputSchema: crawlerIngestInputSchema,
    annotations: {
      title: "Ingest crawler access logs (L5)",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => crawlerIngest(args)),
);

server.registerTool(
  "metrics_query",
  {
    description:
      "Query any metric across the data layers with full provenance (data_class, method, sample_size, caveats). Refuses blended metrics and cross-class aggregation: 'observed' and 'reported' numbers can never be summed, and the error names the per-class alternatives.",
    inputSchema: metricsQueryInputSchema,
    annotations: {
      title: "Query metrics with provenance envelope",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  (args) => wrapHandler(() => metricsQuery(args)),
);

server.registerTool(
  "prompts_generate",
  {
    description:
      "Generate candidate monitoring prompts for a domain from three attributed sources: panel gaps (stored runs where the domain is not cited), GSC top queries (when service-account credentials are configured), and People-Also-Ask questions (when SERPAPI_KEY is set). Every candidate carries its source.",
    inputSchema: promptsGenerateInputSchema,
    annotations: {
      title: "Generate monitoring prompt candidates",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  (args) => wrapHandler(() => promptsGenerate(args)),
);

registerPrompts(server);
registerResources(server);

// Warn (never throw) when a configured model id looks retired or unrecognised.
// A stale id can return an error inside a 200 response, which reads downstream
// as "no citations" rather than "broken call".
logModelHealth();

const transport = new StdioServerTransport();
await server.connect(transport);
log.info(
  "server ready on stdio",
  {
    version: SERVER_VERSION,
    log_level: log.level(),
    tools: [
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
    ],
    prompts: [
      "audit_citation_readiness",
      "audit_competitor_snapshot",
      "audit_crawler_checkup",
      "audit_gap_analysis",
      "audit_sitemap_coverage",
    ],
    resources: [
      "citation://cache/summary",
      "citation://panels",
      "citation://docs/llms-txt",
      "citation://docs/ai-crawlers",
      "citation://domain/{domain}/cited-for",
    ],
  },
);
