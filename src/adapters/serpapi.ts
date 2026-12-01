import { envKey } from "../lib/config.js";
import { fetchJson, ToolFetchError } from "../lib/fetch.js";
import type { Citation, CitationRecord } from "../types.js";
import { makeCitationRecord, makeRunResult, type RunResult } from "./contract.js";

export const SERPAPI_ADAPTER_VERSION = "2.0.0";

export type SerpApiGoogleResponse = {
  error?: string;
  ai_overview?: {
    page_token?: string;
    text_blocks?: Array<{ snippet?: string; text?: string }>;
    references?: Array<{ link?: string; title?: string; snippet?: string }>;
  };
};

export type AiOverviewResult = {
  ai_overview_present: boolean;
  ai_overview_text?: string;
  sources: Citation[];
};

export type SerpApiCaller = (params: Record<string, string>) => Promise<SerpApiGoogleResponse>;

function parseAiOverviewBlocks(
  ao: NonNullable<SerpApiGoogleResponse["ai_overview"]>,
): { text?: string; citations: CitationRecord[] } {
  const textParts: string[] = [];
  for (const block of ao.text_blocks ?? []) {
    const t = block.text ?? block.snippet;
    if (t) textParts.push(t);
  }
  const citations: CitationRecord[] = [];
  const seen = new Set<string>();
  for (const ref of ao.references ?? []) {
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
  return {
    text: textParts.join("\n\n") || undefined,
    citations,
  };
}

function isTokenExpiredError(res: SerpApiGoogleResponse): boolean {
  return Boolean(res.error && /token|expired/i.test(res.error));
}

export async function serpapiAiOverviewRun(
  query: string,
  opts: {
    location?: string;
    hl?: string;
    callApi?: SerpApiCaller;
  } = {},
): Promise<RunResult> {
  const startedAt = new Date().toISOString();
  const callApi: SerpApiCaller =
    opts.callApi ??
    (async (params) => {
      const key = envKey("SERPAPI_KEY");
      if (!key) {
        throw new ToolFetchError({
          type: "missing_key",
          engine: "auto",
          env_var: "SERPAPI_KEY",
          message:
            "Set SERPAPI_KEY to fetch Google AI Overviews. Free tier at https://serpapi.com (100 searches/month).",
        });
      }
      const sp = new URLSearchParams({ ...params, api_key: key });
      return fetchJson<SerpApiGoogleResponse>(
        `https://serpapi.com/search?${sp.toString()}`,
      );
    });

  const baseParams: Record<string, string> = {
    engine: "google",
    q: query,
    hl: opts.hl ?? "en",
  };
  if (opts.location) baseParams.location = opts.location;

  let firstRes = await callApi(baseParams);
  let finalAo = firstRes.ai_overview;
  let searches = 1;
  const warnings: string[] = [];

  if (finalAo?.page_token && !finalAo.text_blocks?.length && !finalAo.references?.length) {
    searches++;
    let secondRes = await callApi({
      engine: "google_ai_overview",
      page_token: finalAo.page_token,
    });

    if (isTokenExpiredError(secondRes)) {
      warnings.push("SerpApi page_token expired; retried once");
      firstRes = await callApi(baseParams);
      searches++;
      if (firstRes.ai_overview?.page_token) {
        searches++;
        secondRes = await callApi({
          engine: "google_ai_overview",
          page_token: firstRes.ai_overview.page_token,
        });
      } else {
        secondRes = firstRes;
      }
    }

    if (secondRes.error) {
      return makeRunResult({
        platform: "google_ai_overview",
        surface: "serp_capture",
        capture_method: "serpapi",
        adapter_version: SERPAPI_ADAPTER_VERSION,
        geo: opts.location ?? null,
        language: opts.hl ?? "en",
        started_at: startedAt,
        raw_response: secondRes,
        usage: { searches },
        status: "error",
        stop_reason: secondRes.error,
        warnings: [...warnings, `SerpApi error: ${secondRes.error}`],
      });
    }

    finalAo = secondRes.ai_overview ?? finalAo;
  }

  if (firstRes.error && !finalAo) {
    return makeRunResult({
      platform: "google_ai_overview",
      surface: "serp_capture",
      capture_method: "serpapi",
      adapter_version: SERPAPI_ADAPTER_VERSION,
      geo: opts.location ?? null,
      language: opts.hl ?? "en",
      started_at: startedAt,
      raw_response: firstRes,
      usage: { searches },
      status: "error",
      stop_reason: firstRes.error,
      warnings: [`SerpApi error: ${firstRes.error}`],
    });
  }

  if (!finalAo) {
    return makeRunResult({
      platform: "google_ai_overview",
      surface: "serp_capture",
      capture_method: "serpapi",
      adapter_version: SERPAPI_ADAPTER_VERSION,
      geo: opts.location ?? null,
      language: opts.hl ?? "en",
      started_at: startedAt,
      raw_response: firstRes,
      usage: { searches },
      status: "ok",
      warnings,
    });
  }

  const parsed = parseAiOverviewBlocks(finalAo);
  return makeRunResult({
    platform: "google_ai_overview",
    surface: "serp_capture",
    capture_method: "serpapi",
    adapter_version: SERPAPI_ADAPTER_VERSION,
    geo: opts.location ?? null,
    language: opts.hl ?? "en",
    started_at: startedAt,
    raw_response: finalAo,
    citations: parsed.citations,
    answer: parsed.text ?? null,
    usage: { searches },
    status: "ok",
    warnings,
  });
}

export async function serpapiAiOverview(
  query: string,
  location?: string,
  hl?: string,
): Promise<AiOverviewResult> {
  const run = await serpapiAiOverviewRun(query, { location, hl });
  if (run.status === "error") {
    throw new ToolFetchError({
      type: "fetch_error",
      url: "https://serpapi.com/search",
      message: run.warnings[0] ?? "SerpApi AI Overview capture failed",
    });
  }
  const sources: Citation[] = run.citations.map((c) => ({
    url: c.url,
    title: c.title,
    rank: c.position,
    snippet: c.cited_text,
  }));
  return {
    ai_overview_present: Boolean(run.answer || sources.length > 0),
    ai_overview_text: run.answer ?? undefined,
    sources,
  };
}
