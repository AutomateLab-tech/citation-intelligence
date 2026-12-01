import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { metricsQuery, METRIC_NAMES } from "../../src/tools/metrics-query.js";
import { EventStore } from "../../src/lib/store/index.js";
import { OfficialStore } from "../../src/lib/store/official.js";
import { referralsImport } from "../../src/tools/referrals-import.js";
import { sampleRun } from "../store/fixtures.js";
import { makeCitationRecord, makeSourceSeen } from "../../src/adapters/contract.js";

const tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ci-phase3-mq-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function seedRuns(root: string): Promise<void> {
  const store = await EventStore.open({ root });

  for (let i = 0; i < 9; i++) {
    await store.append(
      sampleRun({
        run_id: `cited-${i}`,
        query: `q${i}`,
        started_at: `2026-11-2${i % 10}T10:00:00Z`,
        platform: i < 6 ? "openai" : "claude",
        citations: [makeCitationRecord({ url: `https://automatelab.tech/p${i}`, position: i + 1 })],
        sources_seen: [makeSourceSeen(`https://automatelab.tech/p${i}`, 1, "search_result")],
        status: "ok",
      }),
    );
  }

  // A partial run (Anthropic 200-with-error style) must NEVER contribute to a rate.
  await store.append(
    sampleRun({
      run_id: "partial-1",
      query: "partial",
      started_at: "2026-11-25T10:00:00Z",
      platform: "openai",
      citations: [makeCitationRecord({ url: "https://automatelab.tech/partial", position: 1 })],
      sources_seen: [],
      status: "partial",
    }),
  );

  // A clean run that does NOT cite the domain (the denominator's other half).
  await store.append(
    sampleRun({
      run_id: "not-cited",
      query: "notcited",
      started_at: "2026-11-26T10:00:00Z",
      platform: "openai",
      citations: [makeCitationRecord({ url: `https://competitor.example/x`, position: 1 })],
      sources_seen: [makeSourceSeen("https://competitor.example/x", 1, "search_result")],
      status: "ok",
    }),
  );
}

describe("CI-050 metrics_query — cross-class refusal (non-negotiable)", () => {
  const observedMetrics = ["citation_rate", "share_of_citations", "engine_coverage", "ai_referral_sessions"];
  const reportedMetrics = ["ai_impressions", "official_citations"];

  // Table-driven: every blended pseudo-metric name is refused.
  it.each(["visibility_score", "ai_visibility", "blended_visibility"])(
    "refuses the blended metric '%s' with both classes named",
    async (blended) => {
      const root = await makeTempRoot();
      await seedRuns(root);
      await expect(metricsQuery({ metric: blended, domain: "automatelab.tech", root })).rejects.toThrow(
        /blended pseudo-metric that mixes data classes.*never be summed.*observed alternatives:.*reported alternatives:/s,
      );
    },
  );

  it("refuses every observed+reported pair in a table-driven sweep", async () => {
    const root = await makeTempRoot();
    await seedRuns(root);
    for (const observed of observedMetrics) {
      for (const reported of reportedMetrics) {
        await expect(
          metricsQuery({ metrics: [observed, reported], domain: "automatelab.tech", root }),
        ).rejects.toThrow(
          new RegExp(
            `cross-class aggregation refused.*'observed' and 'reported'.*${observed}.*${reported}`,
            "s",
          ),
        );
      }
    }
  });

  it("accepts multiple metrics from one class", async () => {
    const root = await makeTempRoot();
    await seedRuns(root);
    const res = await metricsQuery({
      metrics: ["citation_rate", "share_of_citations"],
      domain: "automatelab.tech",
      root,
    });
    expect(res.data_class).toBe("observed");
    expect(res.results).toHaveLength(2);
  });

  it("rejects unknown metric names", async () => {
    const root = await makeTempRoot();
    await expect(metricsQuery({ metric: "made_up_metric", root })).rejects.toThrow(/Unknown metric/);
  });

  it("requires domain for citation metrics", async () => {
    const root = await makeTempRoot();
    await expect(metricsQuery({ metric: "citation_rate", root })).rejects.toThrow(/requires 'domain'/);
  });
});

describe("CI-050 metrics_query — observed metric computation", () => {
  it("citation_rate: partial runs excluded, envelope carries sample_size and interval", async () => {
    const root = await makeTempRoot();
    await seedRuns(root);

    const res = await metricsQuery({ metric: "citation_rate", domain: "automatelab.tech", root });
    const result = res.results[0]!;

    // 10 clean runs, 9 citing the domain (the partial run is excluded).
    expect(result.sample_size).toBe(10);
    expect(result.rate!.kind).toBe("rate");
    expect(result.rate!.value).toBeCloseTo(0.9, 5);
    expect(result.data_class).toBe("observed");
    expect(result.method).toBeTruthy();
    expect(result.caveats.length).toBeGreaterThan(0);
    // n=10 < 30: no trend line.
    expect(result.rate!.trend_eligible).toBe(false);
  });

  it("citation_rate with a single run renders as a single observation, never a rate", async () => {
    const root = await makeTempRoot();
    const store = await EventStore.open({ root });
    await store.append(sampleRun({ run_id: "only", query: "solo", started_at: "2026-11-01T10:00:00Z" }));

    const res = await metricsQuery({ metric: "citation_rate", domain: "example.com", root });
    const result = res.results[0]!;
    expect(result.sample_size).toBe(1);
    expect(result.rate!.kind).toBe("single_observation");
    expect(result.rate!.label).toBe("single observation");
  });

  it("share_of_citations dedupes per response: repeated URLs count once", async () => {
    const root = await makeTempRoot();
    const store = await EventStore.open({ root });
    await store.append(
      sampleRun({
        run_id: "dupe",
        query: "dupe",
        citations: [
          makeCitationRecord({ url: "https://automatelab.tech/a", position: 1 }),
          makeCitationRecord({ url: "https://automatelab.tech/a", position: 2 }),
          makeCitationRecord({ url: "https://other.example/b", position: 3 }),
        ],
        status: "ok",
      }),
    );

    const res = await metricsQuery({ metric: "share_of_citations", domain: "automatelab.tech", root });
    // 1 distinct domain URL / 2 distinct URLs total = 0.5 (not 2/3).
    expect(res.results[0]!.rate!.value).toBe(0.5);
  });

  it("ai_referral_sessions reads the L4 import and reports unattributed separately", async () => {
    const root = await makeTempRoot();
    await referralsImport({
      csv_content: [
        "date,source,medium,sessions,conversions",
        "2026-11-01,chatgpt.com,referral,100,4",
        "2026-11-01,(direct),(none),500,10",
      ].join("\n"),
      root,
    });

    const res = await metricsQuery({ metric: "ai_referral_sessions", start: "2026-11-01", end: "2026-11-30", root });
    const result = res.results[0]!;
    expect(result.value).toBe(100);
    expect(result.sample_size).toBe(1);
    expect(result.detail!.unattributed_sessions).toBe(500);
    expect(result.surface).toBe("log");
    expect(result.caveats.some((c) => c.includes("not a citation"))).toBe(true);
  });

  it("engine_coverage lists platforms measured and citing", async () => {
    const root = await makeTempRoot();
    await seedRuns(root);
    const res = await metricsQuery({ metric: "engine_coverage", domain: "automatelab.tech", root });
    const result = res.results[0]!;
    expect(result.sample_size).toBe(2); // openai + claude
    expect(result.detail!.platforms_citing).toEqual(["openai", "claude"]);
    expect(result.detail!.platforms_measured).toEqual(["openai", "claude"]);
  });
});

describe("CI-050 metrics_query — group_by emits one envelope per group", () => {
  it("groups observed metrics by platform", async () => {
    const root = await makeTempRoot();
    await seedRuns(root);

    const res = await metricsQuery({
      metrics: ["citation_rate"],
      domain: "automatelab.tech",
      group_by: "platform",
      root,
    });

    expect(res.group_by).toBe("platform");
    const byGroup = new Map(res.results.map((r) => [r.group, r]));
    // seedRuns: 6 openai runs + 3 claude runs cite the domain, both clean.
    expect(byGroup.get("openai")!.sample_size).toBe(7); // 6 cited + 1 not-cited
    expect(byGroup.get("claude")!.sample_size).toBe(3);
    expect(byGroup.get("openai")!.rate!.value).toBeCloseTo(6 / 7, 5);
  });

  it("groups observed metrics by day", async () => {
    const root = await makeTempRoot();
    await seedRuns(root);

    const res = await metricsQuery({
      metrics: ["citation_rate"],
      domain: "automatelab.tech",
      group_by: "day",
      root,
    });

    const days = res.results.map((r) => r.group);
    expect(new Set(days).size).toBe(days.length); // one envelope per distinct day
    expect(days).toContain("2026-11-26");
  });

  it("refuses unsupported observed dimensions instead of silently ignoring them", async () => {
    const root = await makeTempRoot();
    await seedRuns(root);
    await expect(
      metricsQuery({ metric: "citation_rate", domain: "automatelab.tech", group_by: "page", root }),
    ).rejects.toThrow(/not an observed dimension/);
  });

  it("groups reported metrics by an official dimension", async () => {
    const root = await makeTempRoot();
    const official = await OfficialStore.open({ root });
    await official.importRows({
      property: "example.com",
      sourceFile: "bing.csv",
      rows: [
        { platform: "bing", date: "2026-11-01", metric: "citations", dimension: "page", dimension_value: "/a", value: 3, metric_available: true, raw_row: {} },
        { platform: "bing", date: "2026-11-01", metric: "citations", dimension: "page", dimension_value: "/b", value: 2, metric_available: true, raw_row: {} },
      ],
    });

    const res = await metricsQuery({ metric: "official_citations", group_by: "page", property: "example.com", root });
    expect(res.group_by).toBe("page");
    expect(res.results.map((r) => [r.group, r.value])).toEqual([
      ["/a", 3],
      ["/b", 2],
    ]);
  });

  it("refuses observed-only dimensions for reported metrics", async () => {
    const root = await makeTempRoot();
    await expect(
      metricsQuery({ metric: "ai_impressions", group_by: "platform", root }),
    ).rejects.toThrow(/not an official report dimension/);
  });

  it("groups referral sessions by day and refuses a platform breakdown for them", async () => {
    const root = await makeTempRoot();
    await referralsImport({
      csv_content: [
        "date,source,medium,sessions,conversions",
        "2026-11-01,chatgpt.com,referral,100,4",
        "2026-11-02,chatgpt.com,referral,50,1",
      ].join("\n"),
      root,
    });

    const res = await metricsQuery({ metric: "ai_referral_sessions", group_by: "day", root });
    expect(res.results.map((r) => [r.group, r.value])).toEqual([
      ["2026-11-01", 100],
      ["2026-11-02", 50],
    ]);

    await expect(
      metricsQuery({ metric: "ai_referral_sessions", group_by: "platform", root }),
    ).rejects.toThrow(/no platform dimension/);
  });
});

describe("CI-050 metrics_query — reported metric computation", () => {
  it("ai_impressions returns a reported envelope with sample_size 0 and the Google caveats", async () => {
    const root = await makeTempRoot();
    const res = await metricsQuery({ metric: "ai_impressions", root });
    const result = res.results[0]!;
    expect(result.data_class).toBe("reported");
    expect(result.platform).toBe("google_search");
    expect(result.surface).toBe("webmaster_report");
    expect(result.sample_size).toBe(0);
    expect(result.caveats.some((c) => c.includes("impressions only"))).toBe(true);
  });

  it("the registry exposes both classes and the refusal names", () => {
    expect(METRIC_NAMES).toContain("citation_rate");
    expect(METRIC_NAMES).toContain("ai_impressions");
    expect(METRIC_NAMES).toContain("visibility_score"); // refused by name
  });
});
