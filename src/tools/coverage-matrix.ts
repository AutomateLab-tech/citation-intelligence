import { z } from "zod";
import { COVERAGE_MATRIX } from "../lib/coverage.js";
import { EventStore } from "../lib/store/index.js";
import { OfficialStore } from "../lib/store/official.js";
import { ReferralStore } from "../lib/store/referrals.js";
import { CrawlerStore } from "../lib/store/crawler.js";

export const coverageMatrixInputSchema = {
  property: z.string().optional().describe("Optional verified property to check configuration status for."),
  root: z.string().optional().describe("Optional store root directory override."),
};

const inputSchema = z.object(coverageMatrixInputSchema);

export type LayerStatus = "configured" | "not configured";

export async function coverageMatrix(input: z.infer<typeof inputSchema> = {}) {
  const parsed = inputSchema.parse(input);
  const [officialStore, eventStore, referralStore, crawlerStore] = await Promise.all([
    OfficialStore.open({ root: parsed.root }),
    EventStore.open({ root: parsed.root }),
    ReferralStore.open({ root: parsed.root }),
    CrawlerStore.open({ root: parsed.root }),
  ]);

  const bingConfigured = officialStore.hasData("bing", parsed.property);
  const gscConfigured = officialStore.hasData("google_search", parsed.property);
  const l1Configured: LayerStatus = bingConfigured || gscConfigured ? "configured" : "not configured";

  const runs = eventStore.listRuns({});
  const l2Configured: LayerStatus = runs.some((r) => r.surface === "api") ? "configured" : "not configured";
  const l3Configured: LayerStatus = runs.some((r) => r.surface === "serp_capture" || r.surface === "ui")
    ? "configured"
    : "not configured";
  const l4Configured: LayerStatus = referralStore.hasData() ? "configured" : "not configured";
  const l5Configured: LayerStatus = crawlerStore.hasData() ? "configured" : "not configured";

  return {
    property: parsed.property ?? null,
    layers: {
      L1_official_platform_data: {
        status: l1Configured,
        bing_ai_performance: bingConfigured ? ("configured" as const) : ("not configured" as const),
        gsc_gen_ai: gscConfigured ? ("configured" as const) : ("not configured" as const),
      },
      L2_grounded_api_testing: { status: l2Configured },
      L3_consumer_ui_serp_capture: { status: l3Configured },
      L4_referral_analytics: { status: l4Configured },
      L5_crawler_intelligence: { status: l5Configured },
    },
    platforms: COVERAGE_MATRIX,
  };
}
