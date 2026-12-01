import { envKey } from "../lib/config.js";
import { fetchJson, ToolFetchError } from "../lib/fetch.js";
import type {
  AdapterResult,
  CitationRecord,
  SearchQuery,
  SourceSeen,
} from "../types.js";
import {
  makeCitationRecord,
  makeRunResult,
  makeSourceSeen,
  toLegacyAdapterResult,
  type RunResult,
} from "./contract.js";

export const GEMINI_ADAPTER_VERSION = "2.0.0";
export const GEMINI_MODEL = "gemini-2.5-pro";
export const GEMINI_API_REVISION = "2026-05-20";
const REDIRECT_HOST = "vertexaisearch.cloud.google.com";

export type RedirectResolver = (url: string) => Promise<string>;

export type GeminiSearchOptions = {
  model?: string;
  useLegacyGenerateContent?: boolean;
  resolveRedirect?: RedirectResolver;
};

export type GeminiInteractionResponse = {
  id?: string;
  model?: string;
  status?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    search_requests?: number;
  };
  steps?: Array<{
    type?: string;
    arguments?: { queries?: string[] };
    results?: Array<{ url?: string; title?: string }>;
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
  outputs?: Array<{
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
};

export type GeminiLegacyResponse = {
  modelVersion?: string;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
  candidates?: Array<{
    finishReason?: string;
    content?: { parts?: Array<{ text?: string }> };
    groundingMetadata?: {
      webSearchQueries?: string[];
      searchEntryPoint?: { renderedContent?: string };
      groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
      groundingSupports?: Array<{
        segment?: { startIndex?: number; endIndex?: number; text?: string };
        groundingChunkIndices?: number[];
      }>;
    };
  }>;
};

export function isGroundingRedirectUrl(url: string): boolean {
  try {
    return new URL(url).hostname === REDIRECT_HOST;
  } catch {
    return false;
  }
}

export async function defaultResolveRedirect(url: string): Promise<string> {
  if (!isGroundingRedirectUrl(url)) return url;
  try {
    const res = await fetch(url, { method: "HEAD", redirect: "follow" });
    return res.url || url;
  } catch {
    return url;
  }
}

async function resolveUrls(
  urls: string[],
  resolver: RedirectResolver,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = Array.from(new Set(urls));
  await Promise.all(
    unique.map(async (u) => {
      map.set(u, isGroundingRedirectUrl(u) ? await resolver(u) : u);
    }),
  );
  return map;
}

export async function parseGeminiInteractionsResponse(
  res: GeminiInteractionResponse,
  opts: {
    modelId: string;
    startedAt?: string;
    resolveRedirect?: RedirectResolver;
  },
): Promise<RunResult> {
  const resolver = opts.resolveRedirect ?? defaultResolveRedirect;
  const rawUrls: string[] = [];

  for (const step of res.steps ?? []) {
    for (const r of step.results ?? []) {
      if (r.url) rawUrls.push(r.url);
    }
    for (const c of step.content ?? []) {
      for (const ann of c.annotations ?? []) {
        if (ann.url) rawUrls.push(ann.url);
      }
    }
  }
  for (const out of res.outputs ?? []) {
    for (const ann of out.annotations ?? []) {
      if (ann.url) rawUrls.push(ann.url);
    }
  }

  const resolvedMap = await resolveUrls(rawUrls, resolver);
  const queries: SearchQuery[] = [];
  const sourcesSeen: SourceSeen[] = [];
  const seenSourceUrls = new Set<string>();
  const citations: CitationRecord[] = [];
  const seenCitationUrls = new Set<string>();
  const textParts: string[] = [];

  for (const step of res.steps ?? []) {
    if (step.type === "google_search_call") {
      for (const q of step.arguments?.queries ?? []) {
        if (q) {
          queries.push({
            seq: queries.length + 1,
            query: q,
            origin: "api_attributed",
          });
        }
      }
      continue;
    }

    if (step.type === "google_search_result") {
      for (const r of step.results ?? []) {
        if (!r.url) continue;
        const url = resolvedMap.get(r.url) ?? r.url;
        if (seenSourceUrls.has(url)) continue;
        seenSourceUrls.add(url);
        sourcesSeen.push(makeSourceSeen(url, sourcesSeen.length + 1, "grounding_chunk"));
      }
      continue;
    }

    for (const c of step.content ?? []) {
      if (c.text) textParts.push(c.text);
      for (const ann of c.annotations ?? []) {
        if (ann.type !== "url_citation" || !ann.url) continue;
        const url = resolvedMap.get(ann.url) ?? ann.url;
        if (seenCitationUrls.has(url)) continue;
        seenCitationUrls.add(url);
        citations.push(
          makeCitationRecord({
            url,
            position: citations.length + 1,
            title: ann.title,
            span_start: ann.start_index,
            span_end: ann.end_index,
          }),
        );
      }
    }
  }

  for (const out of res.outputs ?? []) {
    if (out.text) textParts.push(out.text);
    for (const ann of out.annotations ?? []) {
      if (ann.type !== "url_citation" || !ann.url) continue;
      const url = resolvedMap.get(ann.url) ?? ann.url;
      if (seenCitationUrls.has(url)) continue;
      seenCitationUrls.add(url);
      citations.push(
        makeCitationRecord({
          url,
          position: citations.length + 1,
          title: ann.title,
          span_start: ann.start_index,
          span_end: ann.end_index,
        }),
      );
    }
  }

  return makeRunResult({
    platform: "gemini",
    surface: "api",
    capture_method: "api",
    adapter_version: GEMINI_ADAPTER_VERSION,
    model_id: opts.modelId,
    model_version: res.model ?? null,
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
          searches: res.usage.search_requests,
        }
      : null,
    status: res.status === "incomplete" || res.status === "failed" ? "partial" : "ok",
    stop_reason: res.status ?? null,
    warnings: [],
  });
}

export async function parseGeminiLegacyResponse(
  res: GeminiLegacyResponse,
  opts: {
    modelId: string;
    startedAt?: string;
    resolveRedirect?: RedirectResolver;
  },
): Promise<RunResult> {
  const resolver = opts.resolveRedirect ?? defaultResolveRedirect;
  const rawUrls: string[] = [];

  for (const cand of res.candidates ?? []) {
    for (const chunk of cand.groundingMetadata?.groundingChunks ?? []) {
      if (chunk.web?.uri) rawUrls.push(chunk.web.uri);
    }
  }
  const resolvedMap = await resolveUrls(rawUrls, resolver);

  const queries: SearchQuery[] = [];
  const sourcesSeen: SourceSeen[] = [];
  const seenSourceUrls = new Set<string>();
  const citations: CitationRecord[] = [];
  const seenCitationUrls = new Set<string>();
  const textParts: string[] = [];
  let finishReason: string | null = null;

  for (const cand of res.candidates ?? []) {
    if (cand.finishReason) finishReason = cand.finishReason;
    for (const p of cand.content?.parts ?? []) {
      if (p.text) textParts.push(p.text);
    }

    const meta = cand.groundingMetadata;
    if (!meta) continue;

    for (const q of meta.webSearchQueries ?? []) {
      if (q) {
        queries.push({
          seq: queries.length + 1,
          query: q,
          origin: "api_attributed",
        });
      }
    }

    const chunks = meta.groundingChunks ?? [];
    for (const chunk of chunks) {
      const raw = chunk.web?.uri;
      if (!raw) continue;
      const url = resolvedMap.get(raw) ?? raw;
      if (seenSourceUrls.has(url)) continue;
      seenSourceUrls.add(url);
      sourcesSeen.push(makeSourceSeen(url, sourcesSeen.length + 1, "grounding_chunk"));
    }

    for (const support of meta.groundingSupports ?? []) {
      for (const idx of support.groundingChunkIndices ?? []) {
        const chunk = chunks[idx];
        const raw = chunk?.web?.uri;
        if (!raw) continue;
        const url = resolvedMap.get(raw) ?? raw;
        if (seenCitationUrls.has(url)) continue;
        seenCitationUrls.add(url);
        citations.push(
          makeCitationRecord({
            url,
            position: citations.length + 1,
            title: chunk.web?.title,
            span_start: support.segment?.startIndex,
            span_end: support.segment?.endIndex,
            cited_text: support.segment?.text,
          }),
        );
      }
    }
  }

  return makeRunResult({
    platform: "gemini",
    surface: "api",
    capture_method: "api",
    adapter_version: GEMINI_ADAPTER_VERSION,
    model_id: opts.modelId,
    model_version: res.modelVersion ?? null,
    started_at: opts.startedAt,
    raw_response: res,
    queries,
    sources_seen: sourcesSeen,
    citations,
    answer: textParts.join("\n") || null,
    usage: res.usageMetadata
      ? {
          input_tokens: res.usageMetadata.promptTokenCount,
          output_tokens: res.usageMetadata.candidatesTokenCount,
          searches: queries.length > 0 ? queries.length : undefined,
        }
      : null,
    status: "ok",
    stop_reason: finishReason,
    warnings: [],
  });
}

export async function geminiRun(
  query: string,
  opts: GeminiSearchOptions = {},
): Promise<RunResult> {
  const key = envKey("GEMINI_API_KEY");
  if (!key) {
    throw new ToolFetchError({
      type: "missing_key",
      engine: "gemini",
      env_var: "GEMINI_API_KEY",
      message:
        "Set GEMINI_API_KEY to use the Gemini engine. Get a key at https://aistudio.google.com/apikey.",
    });
  }

  const model = opts.model ?? GEMINI_MODEL;
  const startedAt = new Date().toISOString();
  const useLegacy =
    opts.useLegacyGenerateContent ?? process.env["CITATION_GEMINI_LEGACY"] === "1";

  if (useLegacy) {
    const body = JSON.stringify({
      system_instruction: {
        parts: [
          {
            text: "You are a search assistant. Answer with inline citations. List each source URL you used.",
          },
        ],
      },
      contents: [{ parts: [{ text: query }] }],
      tools: [{ google_search: {} }],
    });
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
    const res = await fetchJson<GeminiLegacyResponse>(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    return parseGeminiLegacyResponse(res, {
      modelId: model,
      startedAt,
      resolveRedirect: opts.resolveRedirect,
    });
  }

  const body = JSON.stringify({
    model,
    input: query,
    system_instruction:
      "You are a search assistant. Answer with inline citations. List each source URL you used.",
    tools: [{ type: "google_search" }],
  });

  const url = `https://generativelanguage.googleapis.com/v1beta/interactions?key=${encodeURIComponent(key)}`;
  const res = await fetchJson<GeminiInteractionResponse>(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "Api-Revision": GEMINI_API_REVISION,
    },
    body,
  });

  return parseGeminiInteractionsResponse(res, {
    modelId: model,
    startedAt,
    resolveRedirect: opts.resolveRedirect,
  });
}

export async function geminiSearch(
  query: string,
  maxResults: number,
): Promise<AdapterResult> {
  const run = await geminiRun(query);
  return toLegacyAdapterResult(run, maxResults);
}
