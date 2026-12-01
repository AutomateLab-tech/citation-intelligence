/**
 * Published unit prices used by `cost_estimate` (CI-062).
 *
 * Every entry carries the first-party URL it came from and the date it was
 * read. `null` means "not verified" — never a guess, and never silently
 * treated as free. When a price is older than `PRICE_STALE_AFTER_DAYS` the
 * tool labels it stale and tells the caller to re-verify before budgeting.
 */

export type PriceUnit = "per_1000_searches" | "free" | "unknown";

export type PlatformPrice = {
  platform: string;
  unit: PriceUnit;
  /** USD per 1,000 searches. Null when the rate could not be verified. */
  usd_per_1000_searches: number | null;
  /** Searches included free each calendar month, when the vendor documents it. */
  free_searches_per_month?: number;
  /** Searches actually issued per panel run (AI Overview needs two calls). */
  searches_per_run: number;
  source_url: string;
  note: string;
};

export const PRICES_VERIFIED_ON = "2026-11-30";
export const PRICE_STALE_AFTER_DAYS = 180;

export const PRICING: Readonly<Record<string, PlatformPrice>> = {
  claude: {
    platform: "claude",
    unit: "per_1000_searches",
    usd_per_1000_searches: 10,
    searches_per_run: 1,
    source_url: "https://platform.claude.com/docs/en/about-claude/pricing",
    note: "Server-side web_search is billed per 1,000 searches. Model tokens are billed separately and are not included here.",
  },
  gemini: {
    platform: "gemini",
    unit: "per_1000_searches",
    usd_per_1000_searches: 14,
    free_searches_per_month: 5000,
    searches_per_run: 1,
    source_url: "https://ai.google.dev/gemini-api/docs/pricing",
    note: "Grounding with Google Search: first 5,000 queries per month are free, then $14 per 1,000. Tokens billed separately.",
  },
  google_ai_overview: {
    platform: "google_ai_overview",
    unit: "per_1000_searches",
    usd_per_1000_searches: 30,
    searches_per_run: 2,
    source_url: "https://serpapi.com/pricing",
    note: "$0.015 per SerpApi search. An AI Overview needs the Google search call plus the ai_overview call, so each capture is billed as two searches.",
  },
  google_ai_mode: {
    platform: "google_ai_mode",
    unit: "per_1000_searches",
    usd_per_1000_searches: 15,
    searches_per_run: 1,
    source_url: "https://serpapi.com/pricing",
    note: "$0.015 per SerpApi search. One capture per panel run.",
  },
  brave_serp: {
    platform: "brave_serp",
    unit: "unknown",
    usd_per_1000_searches: null,
    searches_per_run: 1,
    source_url: "https://brave.com/search/api/",
    note: "Search API has a free tier and paid plans; the rate for this account was not verified, so no number is projected.",
  },
  perplexity: {
    platform: "perplexity",
    unit: "unknown",
    usd_per_1000_searches: null,
    searches_per_run: 1,
    source_url: "https://docs.perplexity.ai/getting-started/pricing",
    note: "Per-request pricing is published but the exact rate for this model was not captured. Verify before budgeting — no number is projected.",
  },
  openai: {
    platform: "openai",
    unit: "unknown",
    usd_per_1000_searches: null,
    searches_per_run: 1,
    source_url: "https://platform.openai.com/docs/pricing",
    note: "Tokens plus a built-in web search tool fee. The tool fee was not captured, so no number is projected.",
  },
  bing: {
    platform: "bing",
    unit: "free",
    usd_per_1000_searches: 0,
    searches_per_run: 0,
    source_url: "https://www.bing.com/webmasters/",
    note: "Bing AI Performance data arrives as a CSV export from Bing Webmaster Tools. There is no incremental API cost.",
  },
};

export type PriceAge = {
  verified_on: string;
  age_days: number;
  stale: boolean;
};

export function priceAge(now = new Date()): PriceAge {
  const verified = new Date(`${PRICES_VERIFIED_ON}T00:00:00Z`);
  const ageDays = Math.floor((now.getTime() - verified.getTime()) / 86_400_000);
  return {
    verified_on: PRICES_VERIFIED_ON,
    age_days: Math.max(0, ageDays),
    stale: ageDays > PRICE_STALE_AFTER_DAYS,
  };
}
