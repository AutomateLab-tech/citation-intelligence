import type { EngineName } from "./lib/engines.js";

export type Engine = EngineName | "auto";

/** How the data was collected — lets callers understand what the result actually measures. */
export type Surface =
  | "consumer_scrape" // third-party capture of a consumer-facing search surface
  | "api_proxy" // API call to a search-enabled LLM (may differ from consumer product)
  | "web_rank" // traditional web search ranking (not LLM citation)
  | "static_signal"; // static / offline signal (embeddings, Wikipedia, etc.)

export const ENGINE_SURFACE: Record<EngineName, Surface> = {
  perplexity: "api_proxy",
  claude: "api_proxy",
  openai: "api_proxy",
  gemini: "api_proxy",
  google_ai_mode: "consumer_scrape",
  brave_serp: "web_rank",
};

/**
 * One-line note explaining what each engine result actually measures vs the
 * consumer product. Included in every tool response as `interpretation_note`.
 *
 * Every note here is a statement about the transport, not a claim of parity.
 * No API response is pixel-accurate to a consumer session.
 */
export const ENGINE_INTERPRETATION_NOTE: Record<EngineName, string> = {
  google_ai_mode:
    "SerpAPI capture of Google AI Mode for the query. Reflects what a logged-out google.com session returns from the capture location — not a personalised or logged-in session.",
  perplexity:
    "Perplexity Agent API with the web_search tool and Perplexity's own sonar model. Real perplexity.ai sessions differ in model routing and follow-up context.",
  openai:
    "OpenAI Responses API with the web_search tool. ChatGPT consumer sessions use different model routing, memory and personalisation, so citations can differ.",
  claude:
    "Anthropic Messages API with the server-side web_search tool. claude.ai consumer sessions may use a different model tier and citation display.",
  gemini:
    "Gemini API grounding with Google Search (generateContent path, chosen because it exposes the consulted-source list). gemini.google.com applies its own re-ranking.",
  brave_serp:
    "Brave Search API — traditional SERP rank, NOT an LLM citation.",
};

export type Citation = {
  url: string;
  title?: string;
  rank: number;
  snippet?: string;
};

export type NormalizedCitationResult = {
  query: string;
  engine: Engine;
  surface: Surface;
  fetched_at: string;
  citations: Citation[];
  raw_answer?: string;
  cached: boolean;
};

export type AdapterResult = {
  citations: Citation[];
  raw_answer?: string;
};

export type ToolError =
  | { type: "missing_key"; engine: Engine | "google_ai_mode" | "bing_webmaster"; env_var: string; message: string }
  | { type: "no_engine_available"; message: string }
  | { type: "fetch_error"; url: string; message: string; status?: number }
  | { type: "rate_limited"; engine: Engine; message: string }
  | { type: "invalid_input"; field: string; message: string };

// ---------------------------------------------------------------------------
// Measurement taxonomy (v1.0)
//
// These types are additive. The legacy `Engine` / `Surface` contract above is
// kept until the adapter rewrite in Phase 1 so that Phase 0 changes no tool
// output. Everything below is used by the event store today.
// ---------------------------------------------------------------------------

/**
 * Where a number came from. Values are NEVER summed across classes.
 *
 * - `reported`  — the platform told us its own number (GSC, Bing AI Performance).
 * - `observed`  — we ran something and recorded the response ourselves.
 * - `estimated` — inferred from observations; the inference must be stated.
 */
export type DataClass = "observed" | "reported" | "estimated";

/** The surface a measurement was taken on. */
export type MeasurementSurface =
  | "api" // first-party answer API with grounded search
  | "ui" // consumer UI capture
  | "webmaster_report" // platform-reported webmaster data (console / CSV)
  | "serp_capture" // third-party capture of a consumer surface
  | "log" // server or CDN access logs
  | "derived"; // computed from other observations

/** The platform a measurement describes. */
export type Platform =
  | "openai"
  | "gemini"
  | "google_search"
  | "bing"
  | "perplexity"
  | "claude"
  | "google_ai_overview"
  | "google_ai_mode"
  | "brave_serp"
  | "unknown";

/** How the response was obtained. */
export type CaptureMethod =
  | "api"
  | "ui"
  | "serpapi"
  | "csv_import"
  | "log_import"
  | "derived";

/** Whether a run produced a complete, usable observation. */
export type RunStatus = "ok" | "partial" | "error";

/** How an engine obtained a URL. */
export type SourceAccess =
  | "search_result"
  | "open_page"
  | "find_in_page"
  | "grounding_chunk"
  | "unknown";

/** Whether a query was issued by the engine or reported by a platform. */
export type QueryOrigin =
  | "api_attributed"
  | "grounding_phrase"
  | "serp_related"
  | "unknown";

export type SearchQuery = {
  seq: number;
  query: string;
  origin: QueryOrigin;
};

/** A URL the engine READ. Not necessarily cited. */
export type SourceSeen = {
  url: string;
  domain: string;
  rank: number;
  access: SourceAccess;
};

/** A URL the engine CITED. */
export type CitationRecord = {
  url: string;
  domain: string;
  title?: string;
  /** 1-based position within the response's citation list. */
  position: number;
  span_start?: number;
  span_end?: number;
  /** Quoted text the citation supports, where the platform provides it. */
  cited_text?: string;
  /** Publication / last-updated date as reported by the engine. */
  page_age?: string;
};

export type Usage = {
  searches?: number;
  input_tokens?: number;
  output_tokens?: number;
  cost_usd?: number;
};

/**
 * Every metric returned by a tool carries its provenance.
 *
 * A tool that cannot fill `method` and `sample_size` is not allowed to return
 * a number. `sample_size === 1` must render as "single observation", never as
 * a rate.
 */
export type MetricEnvelope<T = number> = {
  value: T;
  data_class: DataClass;
  platform: Platform;
  surface: MeasurementSurface;
  window: { start: string; end: string };
  sample_size: number;
  method: string;
  caveats: string[];
};
