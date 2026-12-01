import { envKey } from "../lib/config.js";
import { fetchJson, ToolFetchError } from "../lib/fetch.js";
import type { AdapterResult, CitationRecord, SearchQuery, SourceSeen } from "../types.js";
import {
  makeCitationRecord,
  makeRunResult,
  makeSourceSeen,
  toLegacyAdapterResult,
  type RunResult,
} from "./contract.js";

export const ANTHROPIC_ADAPTER_VERSION = "2.0.0";
export const ANTHROPIC_MODEL = "claude-sonnet-5-5";
export const ANTHROPIC_WEB_SEARCH_TOOL = "web_search_20260209";
export const ANTHROPIC_COST_PER_SEARCH_USD = 0.01; // $10 per 1,000 searches

export type AnthropicSearchOptions = {
  model?: string;
  toolVersion?: "web_search_20250305" | "web_search_20260209" | "web_search_20260318";
  maxUses?: number;
  allowedDomains?: string[];
  blockedDomains?: string[];
  userLocation?: {
    type?: "approximate";
    city?: string;
    region?: string;
    country?: string;
    timezone?: string;
  };
  maxResumes?: number;
  callApi?: (messages: Array<{ role: string; content: unknown }>) => Promise<AnthropicMsgResponse>;
};

export type AnthropicContentBlock =
  | {
      type: "text";
      text: string;
      citations?: Array<{
        type?: string;
        url?: string;
        title?: string;
        cited_text?: string;
        encrypted_index?: string;
      }>;
    }
  | {
      type: "server_tool_use";
      id?: string;
      name?: string;
      input?: { query?: string };
    }
  | {
      type: "web_search_tool_result";
      tool_use_id?: string;
      content?:
        | Array<{ type?: string; title?: string; url?: string; page_age?: string }>
        | { type: "web_search_tool_result_error"; error_code?: string };
    }
  | { type: string; [key: string]: unknown };

export type AnthropicMsgResponse = {
  id?: string;
  model?: string;
  stop_reason?: string;
  content?: AnthropicContentBlock[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    server_tool_use?: {
      web_search_requests?: number;
    };
  };
};

export function parseAnthropicResponse(
  res: AnthropicMsgResponse,
  opts: { modelId: string; geo?: string; startedAt?: string; extraWarnings?: string[] },
): RunResult {
  const queries: SearchQuery[] = [];
  const sourcesSeen: SourceSeen[] = [];
  const seenSourceUrls = new Set<string>();
  const pageAgeByUrl = new Map<string, string>();
  const citations: CitationRecord[] = [];
  const seenCitationUrls = new Set<string>();
  const textParts: string[] = [];
  const warnings: string[] = [...(opts.extraWarnings ?? [])];
  let hasToolError = false;

  for (const block of res.content ?? []) {
    if (block.type === "server_tool_use") {
      const b = block as Extract<AnthropicContentBlock, { type: "server_tool_use" }>;
      if (b.input?.query) {
        queries.push({
          seq: queries.length + 1,
          query: b.input.query,
          origin: "api_attributed",
        });
      }
      continue;
    }

    if (block.type === "web_search_tool_result") {
      const b = block as Extract<AnthropicContentBlock, { type: "web_search_tool_result" }>;
      if (b.content && !Array.isArray(b.content) && b.content.type === "web_search_tool_result_error") {
        hasToolError = true;
        warnings.push(`web_search_tool_result_error: ${b.content.error_code ?? "unknown"}`);
      } else if (Array.isArray(b.content)) {
        for (const r of b.content) {
          if (!r.url) continue;
          if (r.page_age) pageAgeByUrl.set(r.url, r.page_age);
          if (!seenSourceUrls.has(r.url)) {
            seenSourceUrls.add(r.url);
            sourcesSeen.push(makeSourceSeen(r.url, sourcesSeen.length + 1, "search_result"));
          }
        }
      }
      continue;
    }

    if (block.type === "text") {
      const b = block as Extract<AnthropicContentBlock, { type: "text" }>;
      if (b.text) textParts.push(b.text);
      for (const c of b.citations ?? []) {
        if (!c.url || seenCitationUrls.has(c.url)) continue;
        seenCitationUrls.add(c.url);
        citations.push(
          makeCitationRecord({
            url: c.url,
            position: citations.length + 1,
            title: c.title,
            cited_text: c.cited_text,
            page_age: pageAgeByUrl.get(c.url),
          }),
        );
      }
    }
  }

  const searches = res.usage?.server_tool_use?.web_search_requests;
  const status =
    hasToolError || res.stop_reason === "pause_turn" || res.stop_reason === "max_tokens"
      ? "partial"
      : "ok";
  if (res.stop_reason === "pause_turn") {
    warnings.push("Anthropic response ended with stop_reason=pause_turn");
  }

  return makeRunResult({
    platform: "claude",
    surface: "api",
    capture_method: "api",
    adapter_version: ANTHROPIC_ADAPTER_VERSION,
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
          searches,
          cost_usd:
            typeof searches === "number"
              ? Math.round(searches * ANTHROPIC_COST_PER_SEARCH_USD * 10000) / 10000
              : undefined,
        }
      : null,
    status,
    stop_reason: res.stop_reason ?? null,
    warnings,
  });
}

export async function claudeRun(
  query: string,
  opts: AnthropicSearchOptions = {},
): Promise<RunResult> {
  const model = opts.model ?? ANTHROPIC_MODEL;
  const maxResumes = opts.maxResumes ?? 3;
  const startedAt = new Date().toISOString();

  const callApi =
    opts.callApi ??
    (async (messages: Array<{ role: string; content: unknown }>) => {
      const key = envKey("ANTHROPIC_API_KEY");
      if (!key) {
        throw new ToolFetchError({
          type: "missing_key",
          engine: "claude",
          env_var: "ANTHROPIC_API_KEY",
          message:
            "Set ANTHROPIC_API_KEY to use the Claude engine. Get a key at https://console.anthropic.com.",
        });
      }

      const toolDef: Record<string, unknown> = {
        type: opts.toolVersion ?? ANTHROPIC_WEB_SEARCH_TOOL,
        name: "web_search",
        max_uses: opts.maxUses ?? 5,
      };
      if (opts.allowedDomains?.length) toolDef.allowed_domains = opts.allowedDomains;
      if (opts.blockedDomains?.length) toolDef.blocked_domains = opts.blockedDomains;
      if (opts.userLocation) {
        toolDef.user_location = { type: "approximate", ...opts.userLocation };
      }

      const body = JSON.stringify({
        model,
        max_tokens: 2048,
        system:
          "You are a search assistant. Answer with inline citations. List each source URL you used.",
        tools: [toolDef],
        messages,
      });

      return fetchJson<AnthropicMsgResponse>("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": key,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body,
      });
    });

  const messages: Array<{ role: string; content: unknown }> = [
    { role: "user", content: query },
  ];

  let res = await callApi(messages);
  const allContent: AnthropicContentBlock[] = [...(res.content ?? [])];
  let resumes = 0;

  while (res.stop_reason === "pause_turn" && resumes < maxResumes) {
    resumes++;
    messages.push({ role: "assistant", content: res.content ?? [] });
    res = await callApi(messages);
    allContent.push(...(res.content ?? []));
  }

  const merged: AnthropicMsgResponse = {
    ...res,
    content: allContent,
  };

  return parseAnthropicResponse(merged, {
    modelId: model,
    geo: opts.userLocation?.country,
    startedAt,
  });
}

export async function claudeSearch(
  query: string,
  maxResults: number,
): Promise<AdapterResult> {
  const run = await claudeRun(query);
  return toLegacyAdapterResult(run, maxResults);
}
