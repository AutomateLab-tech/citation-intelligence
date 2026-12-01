import { envKey } from "../lib/config.js";
import { fetchJson, ToolFetchError } from "../lib/fetch.js";
import type { AdapterResult, CitationRecord, SearchQuery } from "../types.js";
import {
  makeCitationRecord,
  makeRunResult,
  toLegacyAdapterResult,
  type RunResult,
} from "./contract.js";

export const GOOGLE_AI_MODE_ADAPTER_VERSION = "2.0.0";

export type GoogleAiModeResponse = {
  error?: string;
  ai_mode?: {
    text_blocks?: Array<{ snippet?: string; text?: string }>;
    references?: Array<{ link?: string; title?: string; source?: string; snippet?: string }>;
    related_questions?: Array<{ question?: string }>;
  };
  text_blocks?: Array<{ snippet?: string; text?: string }>;
  references?: Array<{ link?: string; title?: string; snippet?: string }>;
  related_questions?: Array<{ question?: string }>;
};

export function parseGoogleAiModeResponse(
  res: GoogleAiModeResponse,
  opts: { location?: string; hl?: string; startedAt?: string } = {},
): RunResult {
  if (res.error) {
    return makeRunResult({
      platform: "google_ai_mode",
      surface: "serp_capture",
      capture_method: "serpapi",
      adapter_version: GOOGLE_AI_MODE_ADAPTER_VERSION,
      geo: opts.location ?? null,
      language: opts.hl ?? "en",
      started_at: opts.startedAt,
      raw_response: res,
      usage: { searches: 1 },
      status: "error",
      stop_reason: res.error,
      warnings: [`SerpApi error: ${res.error}`],
    });
  }

  const block = res.ai_mode ?? res;
  const textParts: string[] = [];
  for (const t of block.text_blocks ?? []) {
    const s = t.text ?? t.snippet;
    if (s) textParts.push(s);
  }

  const citations: CitationRecord[] = [];
  const seen = new Set<string>();
  for (const ref of block.references ?? []) {
    if (!ref.link || seen.has(ref.link)) continue;
    seen.add(ref.link);
    citations.push(
      makeCitationRecord({
        url: ref.link,
        position: citations.length + 1,
        title: ref.title,
        cited_text: ref.snippet,
      }),
    );
  }

  const related = block.related_questions ?? res.related_questions ?? [];
  const queries: SearchQuery[] = [];
  for (const rq of related) {
    if (rq.question) {
      queries.push({
        seq: queries.length + 1,
        query: rq.question,
        origin: "serp_related",
      });
    }
  }

  return makeRunResult({
    platform: "google_ai_mode",
    surface: "serp_capture",
    capture_method: "serpapi",
    adapter_version: GOOGLE_AI_MODE_ADAPTER_VERSION,
    geo: opts.location ?? null,
    language: opts.hl ?? "en",
    started_at: opts.startedAt,
    raw_response: res,
    queries,
    citations,
    answer: textParts.join("\n\n") || null,
    usage: { searches: 1 },
    status: "ok",
    warnings: [],
  });
}

export async function googleAiModeRun(
  query: string,
  opts: { location?: string; hl?: string } = {},
): Promise<RunResult> {
  const key = envKey("SERPAPI_KEY");
  if (!key) {
    throw new ToolFetchError({
      type: "missing_key",
      engine: "google_ai_mode",
      env_var: "SERPAPI_KEY",
      message:
        "Set SERPAPI_KEY to use the Google AI Mode engine (separate from ai_overview). Free tier at https://serpapi.com (100 searches/month).",
    });
  }

  const params = new URLSearchParams({
    engine: "google_ai_mode",
    q: query,
    api_key: key,
    hl: opts.hl ?? "en",
  });
  if (opts.location) params.set("location", opts.location);

  const startedAt = new Date().toISOString();
  const res = await fetchJson<GoogleAiModeResponse>(
    `https://serpapi.com/search?${params.toString()}`,
  );
  return parseGoogleAiModeResponse(res, { ...opts, startedAt });
}

export async function googleAiModeSearch(
  query: string,
  maxResults: number,
  opts?: { location?: string; hl?: string },
): Promise<AdapterResult> {
  const run = await googleAiModeRun(query, opts);
  return toLegacyAdapterResult(run, maxResults);
}
