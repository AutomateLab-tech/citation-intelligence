// Bing Webmaster Tools (BWT) adapter - site-level query stats for the
// signals_bing_gap tool. Bing's index backs Copilot, ChatGPT, and Perplexity
// grounding, so a Bing rank gap is an LLM-citation gap.
//
// Auth: BING_WEBMASTER_API_KEY. Generate it in Bing Webmaster Tools ->
//   Settings -> API Access. One key per user covers all verified sites.
// Site: the verified https origin exactly as Bing stores it, WITH a trailing
//   slash (e.g. https://example.com/). Bing has no sc-domain: form.
//
// Transport: Bing JSON/HTTP. Legacy SOAP and POX were retired on 31 August 2026.
// Weekly QueryStats use ASP.NET /Date(ms[+-offset])/ dates.

import { z } from "zod";
import { envKey } from "../lib/config.js";
import { fetchText, ToolFetchError } from "../lib/fetch.js";

const BWT_BASE = "https://ssl.bing.com/webmaster/api.svc/json";

export type BingQueryStat = {
  query: string;
  impressions: number;
  clicks: number;
  position: number;
};

export function parseStatDate(value: string): number {
  const match = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(value);
  return match ? Number(match[1]) : Date.parse(value);
}

export type QueryStatsRow = {
  Query: string; Impressions: number; Clicks: number;
  AvgImpressionPosition: number; AvgClickPosition: number; Date: string;
};

const queryStatsResponse = z.object({
  d: z.array(z.object({
    Query: z.string(),
    Impressions: z.number().finite().nonnegative(),
    Clicks: z.number().finite().nonnegative(),
    AvgImpressionPosition: z.number().finite(),
    AvgClickPosition: z.number().finite(),
    Date: z.string().refine((value) => Number.isFinite(parseStatDate(value))),
  })),
});

export function parseQueryStatsJson(value: unknown): QueryStatsRow[] {
  const result = queryStatsResponse.safeParse(value);
  if (!result.success) throw new Error("Invalid Bing QueryStats JSON response");
  return result.data.d;
}

type Agg = { clicks: number; impressions: number; posWeighted: number };

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

// Validate the JSON envelope, then aggregate weekly rows per query.
export function summarizeBingQueryStats(value: unknown): BingQueryStat[] {
  const byQuery = new Map<string, Agg>();
  for (const row of parseQueryStatsJson(value)) {
    const query = row.Query;
    const impressions = row.Impressions;
    const clicks = row.Clicks;
    const avgPos = row.AvgImpressionPosition;
    const a = byQuery.get(query) ?? { clicks: 0, impressions: 0, posWeighted: 0 };
    a.clicks += clicks;
    a.impressions += impressions;
    a.posWeighted += avgPos * impressions;
    byQuery.set(query, a);
  }
  return Array.from(byQuery.entries())
    .map(([query, a]) => ({
      query,
      impressions: a.impressions,
      clicks: a.clicks,
      position: a.impressions > 0 ? round1(a.posWeighted / a.impressions) : 0,
    }))
    .sort((x, y) => y.impressions - x.impressions);
}

// Fetch the verified site's top queries from BWT. siteUrl is the verified https
// origin with a trailing slash (e.g. https://example.com/). Retries on 503/502/
// 429 (the edge throws intermittent 503s) up to 3 times with linear backoff.
export async function fetchBingQueryStats(siteUrl: string): Promise<BingQueryStat[]> {
  const apikey = envKey("BING_WEBMASTER_API_KEY");
  if (!apikey) {
    throw new ToolFetchError({
      type: "missing_key",
      engine: "bing_webmaster",
      env_var: "BING_WEBMASTER_API_KEY",
      message:
        "Set BING_WEBMASTER_API_KEY to use the Bing Webmaster engine. " +
        "Generate a key at https://www.bing.com/webmasters (Settings -> API Access).",
    });
  }

  const params = new URLSearchParams({ apikey, siteUrl });
  const url = `${BWT_BASE}/GetQueryStats?${params.toString()}`;

  let lastStatus = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { text, status } = await fetchText(url, {
      headers: { accept: "application/json" },
      redactQueryParams: ["apikey"],
    });
    if (status >= 200 && status < 300) {
      try { return summarizeBingQueryStats(JSON.parse(text)); }
      catch { throw new ToolFetchError({ type: "fetch_error", url: `${BWT_BASE}/GetQueryStats`, message: "Invalid Bing QueryStats JSON response", status }); }
    }
    lastStatus = status;
    if (status !== 503 && status !== 502 && status !== 429) break;
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  throw new ToolFetchError({
    type: "fetch_error",
    url: `${BWT_BASE}/GetQueryStats`,
    status: lastStatus,
    message: `Bing Webmaster GetQueryStats: HTTP ${lastStatus}`,
  });
}
