import { envKey } from "../lib/config.js";
import { fetchJson, ToolFetchError } from "../lib/fetch.js";
import { log } from "../lib/log.js";
import type { AdapterResult, SearchQuery, SourceAccess, SourceSeen, CitationRecord } from "../types.js";
import {
  makeCitationRecord,
  makeRunResult,
  makeSourceSeen,
  toLegacyAdapterResult,
  type RunResult,
} from "./contract.js";

export const OPENAI_ADAPTER_VERSION = "2.0.0";
export const OPENAI_MODEL = "gpt-5-search-api";

export type OpenAiSearchOptions = {
  model?: string;
  maxResults?: number;
  allowedDomains?: string[];
  blockedDomains?: string[];
  userLocation?: {
    type?: "approximate";
    country?: string;
    city?: string;
    region?: string;
    timezone?: string;
  };
  searchContextSize?: "low" | "medium" | "high";
  externalWebAccess?: boolean;
};

export type OpenAiResponsesResult = {
  id?: string;
  model?: string;
  status?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
  output?: Array<{
    type: string;
    status?: string;
    action?: {
      type?: string;
      query?: string;
      queries?: string[];
      url?: string;
      sources?: Array<{ url?: string; title?: string }>;
    };
    content?: Array<{
      type: string;
      text?: string;
      annotations?: Array<{
        type: string;
        url?: string;
        title?: string;
        start_index?: number;
        end_index?: number;
      }>;
    }>;
  }>;
};

function mapActionAccess(actionType?: string): SourceAccess {
  if (actionType === "search") return "search_result";
  if (actionType === "open_page") return "open_page";
  if (actionType === "find_in_page") return "find_in_page";
  return "unknown";
}

export function parseOpenAiResponse(
  res: OpenAiResponsesResult,
  opts: {
    modelId: string;
    geo?: string;
    startedAt?: string;
  },
): RunResult {
  const queries: SearchQuery[] = [];
  const sourcesSeen: SourceSeen[] = [];
  const seenSourceUrls = new Set<string>();
  const citations: CitationRecord[] = [];
  const seenCitationUrls = new Set<string>();
  const textParts: string[] = [];
  const warnings: string[] = [];

  for (const out of res.output ?? []) {
    if (out.type === "web_search_call" && out.action) {
      const actionQueries = out.action.queries ?? (out.action.query ? [out.action.query] : []);
      for (const q of actionQueries) {
        if (q) {
          queries.push({
            seq: queries.length + 1,
            query: q,
            origin: "api_attributed",
          });
        }
      }

      const access = mapActionAccess(out.action.type);
      for (const src of out.action.sources ?? []) {
        if (!src.url || seenSourceUrls.has(src.url)) continue;
        seenSourceUrls.add(src.url);
        sourcesSeen.push(makeSourceSeen(src.url, sourcesSeen.length + 1, access));
      }
      if (out.action.url && !seenSourceUrls.has(out.action.url)) {
        seenSourceUrls.add(out.action.url);
        sourcesSeen.push(makeSourceSeen(out.action.url, sourcesSeen.length + 1, access));
      }
      continue;
    }

    for (const c of out.content ?? []) {
      if (c.type === "output_text" && c.text) {
        textParts.push(c.text);
      }
      for (const ann of c.annotations ?? []) {
        if (ann.type !== "url_citation" || !ann.url || seenCitationUrls.has(ann.url)) {
          continue;
        }
        seenCitationUrls.add(ann.url);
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

  const status = res.status === "incomplete" || res.status === "failed" ? "partial" : "ok";
  if (status === "partial") {
    warnings.push(`OpenAI response status was '${res.status}'`);
  }

  return makeRunResult({
    platform: "openai",
    surface: "api",
    capture_method: "api",
    adapter_version: OPENAI_ADAPTER_VERSION,
    model_id: opts.modelId,
    model_version: res.model ?? null,
    geo: opts.geo ?? null,
    started_at: opts.startedAt,
    raw_response: res,
    queries,
    sources_seen: sourcesSeen,
    citations,
    answer: textParts.join("\n") || null,
    usage: res.usage
      ? {
          input_tokens: res.usage.input_tokens,
          output_tokens: res.usage.output_tokens,
          searches: queries.length > 0 ? queries.length : undefined,
        }
      : null,
    status,
    stop_reason: res.status ?? null,
    warnings,
  });
}

export async function openaiRun(
  query: string,
  opts: OpenAiSearchOptions = {},
): Promise<RunResult> {
  const key = envKey("OPENAI_API_KEY");
  if (!key) {
    throw new ToolFetchError({
      type: "missing_key",
      engine: "openai",
      env_var: "OPENAI_API_KEY",
      message:
        "Set OPENAI_API_KEY to use the ChatGPT engine. Get a key at https://platform.openai.com.",
    });
  }

  const model = opts.model ?? OPENAI_MODEL;
  log.debug("openai web_search", { model });

  const webSearchTool: Record<string, unknown> = { type: "web_search" };
  if (opts.allowedDomains?.length || opts.blockedDomains?.length) {
    const filters: Record<string, string[]> = {};
    if (opts.allowedDomains?.length) filters.allowed_domains = opts.allowedDomains;
    if (opts.blockedDomains?.length) filters.blocked_domains = opts.blockedDomains;
    webSearchTool.filters = filters;
  }
  if (opts.userLocation) {
    webSearchTool.user_location = { type: "approximate", ...opts.userLocation };
  }
  if (opts.searchContextSize) {
    webSearchTool.search_context_size = opts.searchContextSize;
  }
  if (opts.externalWebAccess !== undefined) {
    webSearchTool.external_web_access = opts.externalWebAccess;
  }

  const body = JSON.stringify({
    model,
    tools: [webSearchTool],
    include: ["web_search_call.action.sources"],
    instructions:
      "You are a search assistant. Answer with inline citations. List each source URL you used.",
    input: query,
  });

  const startedAt = new Date().toISOString();
  const res = await fetchJson<OpenAiResponsesResult>(
    "https://api.openai.com/v1/responses",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body,
    },
  );

  return parseOpenAiResponse(res, {
    modelId: model,
    geo: opts.userLocation?.country,
    startedAt,
  });
}

export async function openaiSearch(
  query: string,
  maxResults: number,
): Promise<AdapterResult> {
  const run = await openaiRun(query, { maxResults });
  return toLegacyAdapterResult(run, maxResults);
}
