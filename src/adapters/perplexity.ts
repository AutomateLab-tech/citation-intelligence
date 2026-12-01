import { envKey } from "../lib/config.js";
import { fetchJson, ToolFetchError } from "../lib/fetch.js";
import type { AdapterResult, CitationRecord, SearchQuery } from "../types.js";
import {
  makeCitationRecord,
  makeRunResult,
  toLegacyAdapterResult,
  type RunResult,
} from "./contract.js";

export const PERPLEXITY_ADAPTER_VERSION = "2.0.0";
export const PERPLEXITY_MODEL_DEFAULT = "perplexity/sonar";

export type PerplexityAgentOptions = {
  model?: string;
  preset?: string;
  country?: string;
  searchLanguageFilter?: string[];
  searchDomainFilter?: string[];
  searchRecencyFilter?: "hour" | "day" | "week" | "month" | "year";
};

export type PerplexitySearchApiOptions = {
  searchType?: "web" | "fast" | "people";
  maxResults?: number;
  country?: string;
  searchLanguageFilter?: string[];
  searchDomainFilter?: string[];
};

export type PerplexityAgentResponse = {
  id?: string;
  model?: string;
  status?: string;
  output_text?: string;
  output?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      text?: string;
      annotations?: Array<{
        type?: string;
        url?: string;
        title?: string;
        start_index?: number;
        end_index?: number;
      }>;
    }>;
  }>;
  citations?: string[];
  search_results?: Array<{
    title?: string;
    url?: string;
    snippet?: string;
    date?: string;
    last_updated?: string;
  }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
};

export type PerplexitySearchApiResponse = {
  results?: Array<{
    title?: string;
    url?: string;
    snippet?: string;
    date?: string;
    last_updated?: string;
  }>;
};

export function parsePerplexityAgentResponse(
  res: PerplexityAgentResponse,
  opts: { modelId: string; geo?: string; language?: string; startedAt?: string },
): RunResult {
  const citations: CitationRecord[] = [];
  const seen = new Set<string>();
  const textParts: string[] = [];

  if (res.output_text) {
    textParts.push(res.output_text);
  }
  for (const out of res.output ?? []) {
    for (const c of out.content ?? []) {
      if (c.text && !res.output_text) textParts.push(c.text);
      for (const ann of c.annotations ?? []) {
        if (!ann.url || seen.has(ann.url)) continue;
        seen.add(ann.url);
        citations.push(
          makeCitationRecord({
            url: ann.url,
            position: citations.length + 1,
            title: ann.title,
            span_start: ann.start_index,
            span_end: ann.end_index,
          }),
        );
      }
    }
  }

  for (const r of res.search_results ?? []) {
    if (!r.url || seen.has(r.url)) continue;
    seen.add(r.url);
    citations.push(
      makeCitationRecord({
        url: r.url,
        position: citations.length + 1,
        title: r.title,
        cited_text: r.snippet,
        page_age: r.last_updated ?? r.date,
      }),
    );
  }

  for (const url of res.citations ?? []) {
    if (!url || seen.has(url)) continue;
    seen.add(url);
    citations.push(
      makeCitationRecord({
        url,
        position: citations.length + 1,
      }),
    );
  }

  // Per D3: never approximate sources_seen from a separate Search API call.
  return makeRunResult({
    platform: "perplexity",
    surface: "api",
    capture_method: "api",
    adapter_version: PERPLEXITY_ADAPTER_VERSION,
    model_id: opts.modelId,
    model_version: res.model ?? null,
    geo: opts.geo ?? null,
    language: opts.language ?? null,
    started_at: opts.startedAt,
    raw_response: res,
    queries: [],
    sources_seen: [],
    citations,
    answer: textParts.join("\n") || null,
    usage: res.usage
      ? {
          input_tokens: res.usage.input_tokens,
          output_tokens: res.usage.output_tokens,
        }
      : null,
    status: res.status === "incomplete" || res.status === "failed" ? "partial" : "ok",
    stop_reason: res.status ?? null,
    warnings: [],
  });
}

export async function perplexityRun(
  query: string,
  opts: PerplexityAgentOptions = {},
): Promise<RunResult> {
  const key = envKey("PERPLEXITY_API_KEY");
  if (!key) {
    throw new ToolFetchError({
      type: "missing_key",
      engine: "perplexity",
      env_var: "PERPLEXITY_API_KEY",
      message:
        "Set PERPLEXITY_API_KEY to use the Perplexity engine. Sign up at https://www.perplexity.ai/settings/api",
    });
  }

  const model = opts.model ?? PERPLEXITY_MODEL_DEFAULT;
  const webSearchTool: Record<string, unknown> = { type: "web_search" };
  if (opts.country) webSearchTool.country = opts.country;
  if (opts.searchLanguageFilter?.length) {
    webSearchTool.search_language_filter = opts.searchLanguageFilter;
  }
  if (opts.searchDomainFilter?.length) {
    webSearchTool.search_domain_filter = opts.searchDomainFilter;
  }
  if (opts.searchRecencyFilter) {
    webSearchTool.search_recency_filter = opts.searchRecencyFilter;
  }

  const payload: Record<string, unknown> = {
    input: query,
    instructions:
      "You are a search assistant. Answer with inline citations. List each source URL you used.",
    tools: [webSearchTool],
  };
  if (opts.preset) {
    payload.preset = opts.preset;
  } else {
    payload.model = model;
  }

  const startedAt = new Date().toISOString();
  const res = await fetchJson<PerplexityAgentResponse>(
    "https://api.perplexity.ai/v1/agent",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );

  return parsePerplexityAgentResponse(res, {
    modelId: opts.preset ?? model,
    geo: opts.country,
    language: opts.searchLanguageFilter?.[0],
    startedAt,
  });
}

/** Retrieval-only Search API (`POST /search`). */
export async function perplexitySearchApi(
  queries: string | string[],
  opts: PerplexitySearchApiOptions = {},
): Promise<{
  queries: SearchQuery[];
  results: NonNullable<PerplexitySearchApiResponse["results"]>;
}> {
  const key = envKey("PERPLEXITY_API_KEY");
  if (!key) {
    throw new ToolFetchError({
      type: "missing_key",
      engine: "perplexity",
      env_var: "PERPLEXITY_API_KEY",
      message:
        "Set PERPLEXITY_API_KEY to use the Perplexity Search API. Sign up at https://www.perplexity.ai/settings/api",
    });
  }

  const queryList = Array.isArray(queries) ? queries : [queries];
  const payload: Record<string, unknown> = {
    query: queryList.length === 1 ? queryList[0] : queryList,
    max_results: opts.maxResults ?? 10,
    search_type: opts.searchType ?? "web",
  };
  if (opts.country) payload.country = opts.country;
  if (opts.searchLanguageFilter?.length) {
    payload.search_language_filter = opts.searchLanguageFilter;
  }
  if (opts.searchDomainFilter?.length) {
    payload.search_domain_filter = opts.searchDomainFilter;
  }

  const res = await fetchJson<PerplexitySearchApiResponse>(
    "https://api.perplexity.ai/search",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );

  return {
    queries: queryList.map((q, idx) => ({
      seq: idx + 1,
      query: q,
      origin: "api_attributed",
    })),
    results: res.results ?? [],
  };
}

export async function perplexitySearch(
  query: string,
  maxResults: number,
  model: string = PERPLEXITY_MODEL_DEFAULT,
): Promise<AdapterResult> {
  const run = await perplexityRun(query, { model });
  return toLegacyAdapterResult(run, maxResults);
}
