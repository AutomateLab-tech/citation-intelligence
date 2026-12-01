import { z } from "zod";
import { loadPanel } from "../lib/panels.js";
import { PRICING, priceAge, type PlatformPrice } from "../lib/pricing.js";

/**
 * `cost_estimate` (CI-062).
 *
 * Projects pass-through cost for a panel. Every row carries the unit price,
 * the first-party source URL and the date that price was read. Platforms whose
 * rate is not verified return `projected_usd: null` and are excluded from the
 * total — an unknown rate is never rendered as $0.
 */

export const COSTABLE_PLATFORMS = [
  "perplexity",
  "claude",
  "openai",
  "gemini",
  "google_ai_mode",
  "google_ai_overview",
  "brave_serp",
  "bing",
] as const;

export type CostablePlatform = (typeof COSTABLE_PLATFORMS)[number];

export const costEstimateInputSchema = {
  panel_id: z
    .string()
    .optional()
    .describe("Load prompt count from a saved panel. Ignored when 'prompts' is provided."),
  prompts: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Number of prompts. Required unless panel_id resolves one."),
  platforms: z
    .array(z.enum(COSTABLE_PLATFORMS))
    .min(1)
    .optional()
    .describe("Platforms to price. Defaults to the answer engines."),
  runs_per_prompt: z
    .number()
    .int()
    .positive()
    .default(1)
    .describe("How many times each prompt is run per period (default 1)."),
  months: z
    .number()
    .int()
    .positive()
    .default(1)
    .describe("Billing periods to project (default 1). Free tiers apply per month."),
};

const inputSchema = z.object(costEstimateInputSchema);

const DEFAULT_PLATFORMS: CostablePlatform[] = [
  "perplexity",
  "claude",
  "openai",
  "gemini",
  "google_ai_mode",
];

export type CostRow = {
  platform: CostablePlatform;
  searches_per_month: number;
  searches_projected: number;
  free_searches_per_month: number;
  billable_searches: number;
  unit_price_usd_per_1000_searches: number | null;
  projected_usd: number | null;
  data_class: "estimated";
  method: string;
  source_url: string;
  caveats: string[];
};

function costRow(platform: CostablePlatform, perMonth: number, months: number): CostRow {
  const price: PlatformPrice = PRICING[platform]!;
  const searchesPerMonth = perMonth * price.searches_per_run;
  const searchesProjected = searchesPerMonth * months;
  const free = price.free_searches_per_month ?? 0;
  const billable = Math.max(0, searchesPerMonth - free) * months;

  const projected =
    price.usd_per_1000_searches === null
      ? null
      : Math.round((billable / 1000) * price.usd_per_1000_searches * 100) / 100;

  return {
    platform,
    searches_per_month: searchesPerMonth,
    searches_projected: searchesProjected,
    free_searches_per_month: free,
    billable_searches: billable,
    unit_price_usd_per_1000_searches: price.usd_per_1000_searches,
    projected_usd: projected,
    data_class: "estimated",
    method: `searches × published unit price (${price.source_url}), read ${priceAge().verified_on}`,
    source_url: price.source_url,
    caveats: [
      price.note,
      ...(price.usd_per_1000_searches === null
        ? ["rate not verified — no dollar figure is projected for this platform"]
        : []),
      ...(free > 0 ? [`first ${free.toLocaleString("en-US")} searches each month are free`] : []),
      "model tokens are billed separately and are not included",
    ],
  };
}

export async function costEstimate(input: z.infer<typeof inputSchema>) {
  const parsed = inputSchema.parse(input);

  let prompts = parsed.prompts;
  let panelNote: string | null = null;
  if (!prompts && parsed.panel_id) {
    const panel = await loadPanel(parsed.panel_id);
    if (!panel) throw new Error(`panel '${parsed.panel_id}' not found`);
    prompts = panel.queries.length;
    panelNote = `prompt count read from panel '${panel.name}'`;
  }
  if (!prompts) throw new Error("Provide 'prompts' or a 'panel_id' with at least one query");

  const platforms = parsed.platforms ?? DEFAULT_PLATFORMS;
  const rows = platforms.map((p) => costRow(p, prompts! * parsed.runs_per_prompt, parsed.months));

  const known = rows.filter((r) => r.projected_usd !== null);
  const unknown = rows.filter((r) => r.projected_usd === null).map((r) => r.platform);
  const totalKnown = Math.round(known.reduce((acc, r) => acc + (r.projected_usd ?? 0), 0) * 100) / 100;
  const age = priceAge();

  return {
    spec: {
      prompts,
      runs_per_prompt: parsed.runs_per_prompt,
      months: parsed.months,
      platforms,
      searches_per_prompt: parsed.runs_per_prompt,
      note: panelNote,
    },
    prices_verified_on: age.verified_on,
    prices_age_days: age.age_days,
    prices_stale: age.stale,
    per_platform: rows,
    projected_usd_known_platforms: totalKnown,
    unknown_cost_platforms: unknown,
    caveats: [
      "this is a projected pass-through cost, not an invoice; providers bill in arrears and change prices",
      "model token costs are not included — only the search/grounding unit price is modelled",
      ...(unknown.length > 0
        ? [`no verified rate for: ${unknown.join(", ")} — the total excludes them and is therefore a floor, not a ceiling`]
        : []),
      ...(age.stale ? [`prices were read ${age.age_days} days ago — re-verify before budgeting`] : []),
    ],
    method: "prompts × runs per prompt × months, multiplied by each platform's published per-search unit price",
  };
}
