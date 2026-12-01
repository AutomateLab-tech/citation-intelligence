import { canonicalJson, sha256Hex, uuidv7 } from "../lib/store/events.js";
import { domainOfUrl } from "../lib/domains.js";
import type {
  AdapterResult,
  CaptureMethod,
  Citation,
  CitationRecord,
  MeasurementSurface,
  Platform,
  RunStatus,
  SearchQuery,
  SourceAccess,
  SourceSeen,
  Usage,
} from "../types.js";

/**
 * Contract v2 for every search/citation adapter.
 *
 * Every adapter returns `RunResult` and nothing else. It preserves:
 * - what the engine actually searched (`queries`)
 * - what URLs the engine read (`sources_seen`)
 * - what URLs the engine cited (`citations`, with spans and quoted text)
 * - which model actually answered (`model_version` echoed from response)
 * - whether the run is usable (`status === "ok"`) or degraded (`"partial"` / `"error"`)
 */
export type RunResult = {
  run_id: string;
  platform: Platform;
  surface: MeasurementSurface;
  capture_method: CaptureMethod;
  adapter_version: string;
  model_id: string | null;
  model_version: string | null;
  geo: string | null;
  language: string | null;
  started_at: string;
  evidence_hash: string;
  queries: SearchQuery[];
  sources_seen: SourceSeen[];
  citations: CitationRecord[];
  answer: string | null;
  usage: Usage | null;
  status: RunStatus;
  stop_reason: string | null;
  warnings: string[];
};

/** Only complete ("ok") runs may contribute to a Citation Rate or Share of Citations. */
export function isCleanObservation(run: Pick<RunResult, "status">): boolean {
  return run.status === "ok";
}

/**
 * Compute Citation Rate over a set of runs for a target domain, excluding
 * `partial` and `error` runs from both numerator and denominator.
 */
export function computeCitationRate(
  runs: readonly RunResult[],
  targetDomain: string,
): { rate: number | null; cited: number; total: number } {
  const clean = runs.filter(isCleanObservation);
  if (clean.length === 0) return { rate: null, cited: 0, total: 0 };
  const target = targetDomain.toLowerCase().replace(/^www\./, "");
  let cited = 0;
  for (const run of clean) {
    const hit = run.citations.some(
      (c) => c.domain.toLowerCase().replace(/^www\./, "") === target,
    );
    if (hit) cited++;
  }
  return { rate: cited / clean.length, cited, total: clean.length };
}

/** Compute read-but-not-cited URLs from a RunResult. */
export function readNotCited(run: Pick<RunResult, "sources_seen" | "citations">): SourceSeen[] {
  const citedUrls = new Set(run.citations.map((c) => c.url));
  return run.sources_seen.filter((s) => !citedUrls.has(s.url));
}

/** Build a RunResult with generated `run_id`, `started_at`, and `evidence_hash`. */
export function makeRunResult(params: {
  platform: Platform;
  surface: MeasurementSurface;
  capture_method: CaptureMethod;
  adapter_version: string;
  model_id?: string | null;
  model_version?: string | null;
  geo?: string | null;
  language?: string | null;
  started_at?: string;
  raw_response: unknown;
  queries?: SearchQuery[];
  sources_seen?: SourceSeen[];
  citations?: CitationRecord[];
  answer?: string | null;
  usage?: Usage | null;
  status?: RunStatus;
  stop_reason?: string | null;
  warnings?: string[];
}): RunResult {
  return {
    run_id: uuidv7(),
    platform: params.platform,
    surface: params.surface,
    capture_method: params.capture_method,
    adapter_version: params.adapter_version,
    model_id: params.model_id ?? null,
    model_version: params.model_version ?? null,
    geo: params.geo ?? null,
    language: params.language ?? null,
    started_at: params.started_at ?? new Date().toISOString(),
    evidence_hash: sha256Hex(canonicalJson(params.raw_response)),
    queries: params.queries ?? [],
    sources_seen: params.sources_seen ?? [],
    citations: params.citations ?? [],
    answer: params.answer ?? null,
    usage: params.usage ?? null,
    status: params.status ?? "ok",
    stop_reason: params.stop_reason ?? null,
    warnings: params.warnings ?? [],
  };
}

/** Helper to construct a SourceSeen with automatic domain extraction. */
export function makeSourceSeen(
  url: string,
  rank: number,
  access: SourceAccess = "unknown",
): SourceSeen {
  return {
    url,
    domain: domainOfUrl(url) ?? "",
    rank,
    access,
  };
}

/** Helper to construct a CitationRecord with automatic domain extraction. */
export function makeCitationRecord(params: {
  url: string;
  position: number;
  title?: string;
  span_start?: number;
  span_end?: number;
  cited_text?: string;
  page_age?: string;
}): CitationRecord {
  return {
    url: params.url,
    domain: domainOfUrl(params.url) ?? "",
    title: params.title,
    position: params.position,
    span_start: params.span_start,
    span_end: params.span_end,
    cited_text: params.cited_text,
    page_age: params.page_age,
  };
}

/**
 * Bridge a v2 RunResult back to the legacy AdapterResult for v0.12/v0.13
 * callers until Phase 4 tool consolidation.
 */
export function toLegacyAdapterResult(
  run: RunResult,
  maxResults?: number,
): AdapterResult {
  const slice = maxResults ? run.citations.slice(0, maxResults) : run.citations;
  const citations: Citation[] = slice.map((c) => ({
    url: c.url,
    title: c.title,
    rank: c.position,
    snippet: c.cited_text,
  }));
  return {
    citations,
    raw_answer: run.answer ?? undefined,
  };
}
