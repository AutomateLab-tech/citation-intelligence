import { describe, expect, it } from "vitest";
import { costEstimate } from "../../src/tools/cost-estimate.js";
import { PRICES_VERIFIED_ON, PRICING, priceAge } from "../../src/lib/pricing.js";

describe("CI-062 cost_estimate", () => {
  it("prices 3,000 Claude searches at exactly $30 with the source URL in the output", async () => {
    const result = await costEstimate({ prompts: 3000, platforms: ["claude"] });
    const row = result.per_platform[0]!;

    expect(row.searches_projected).toBe(3000);
    expect(row.projected_usd).toBe(30);
    expect(row.source_url).toBe("https://platform.claude.com/docs/en/about-claude/pricing");
    expect(result.projected_usd_known_platforms).toBe(30);
    expect(result.prices_verified_on).toBe(PRICES_VERIFIED_ON);
  });

  it("applies the Gemini free tier per month and bills the remainder", async () => {
    const result = await costEstimate({ prompts: 6000, platforms: ["gemini"] });
    const row = result.per_platform[0]!;

    // 6,000 searches − 5,000 free = 1,000 billable × $14/1,000 = $14.
    expect(row.free_searches_per_month).toBe(5000);
    expect(row.billable_searches).toBe(1000);
    expect(row.projected_usd).toBe(14);
  });

  it("counts two SerpApi searches per AI Overview capture", async () => {
    const result = await costEstimate({ prompts: 1000, platforms: ["google_ai_overview"] });
    expect(result.per_platform[0]!.searches_projected).toBe(2000);
    expect(result.per_platform[0]!.projected_usd).toBe(60);
  });

  it("returns null — never $0 — for unverified rates and excludes them from the total", async () => {
    const result = await costEstimate({ prompts: 1000, platforms: ["perplexity", "openai", "claude"] });

    const perplexity = result.per_platform.find((r) => r.platform === "perplexity")!;
    expect(perplexity.projected_usd).toBeNull();
    expect(perplexity.unit_price_usd_per_1000_searches).toBeNull();
    expect(result.unknown_cost_platforms.sort()).toEqual(["openai", "perplexity"]);
    expect(result.projected_usd_known_platforms).toBe(10);
    expect(result.caveats.join(" ")).toMatch(/floor, not a ceiling/);
  });

  it("treats CSV-imported Bing data as free", async () => {
    const result = await costEstimate({ prompts: 1000, platforms: ["bing"] });
    expect(result.per_platform[0]!.projected_usd).toBe(0);
    expect(result.unknown_cost_platforms).toEqual([]);
  });

  it("labels prices stale once the verification date is old", () => {
    const old = priceAge(new Date(`${PRICES_VERIFIED_ON}T00:00:00Z`));
    expect(old.stale).toBe(false);
    const later = priceAge(new Date(Date.now() + 400 * 86_400_000));
    expect(later.stale).toBe(true);
    expect(later.age_days).toBeGreaterThan(180);
  });

  it("every price names a first-party source and a note", () => {
    for (const [name, price] of Object.entries(PRICING)) {
      expect(price.source_url, name).toMatch(/^https:\/\//);
      expect(price.note.length, name).toBeGreaterThan(10);
      if (price.unit === "unknown") expect(price.usd_per_1000_searches, name).toBeNull();
    }
  });

  it("projects multiple months", async () => {
    const result = await costEstimate({ prompts: 1000, platforms: ["claude"], months: 3 });
    expect(result.per_platform[0]!.projected_usd).toBe(30);
  });

  it("requires prompts or a panel", async () => {
    await expect(costEstimate({})).rejects.toThrow(/Provide 'prompts'/);
  });
});
