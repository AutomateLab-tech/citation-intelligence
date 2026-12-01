import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { reportAiVisibility } from "../../src/tools/report-ai-visibility.js";
import { referralsImport } from "../../src/tools/referrals-import.js";
import { EventStore } from "../../src/lib/store/index.js";
import { OfficialStore } from "../../src/lib/store/official.js";
import { CrawlerStore } from "../../src/lib/store/crawler.js";
import { TOOL_OUTPUT_SCHEMAS } from "../../src/output-schemas.js";
import { sampleRun } from "../store/fixtures.js";
import { makeCitationRecord, makeSourceSeen } from "../../src/adapters/contract.js";

const tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ci-phase4-report-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function seedEverything(root: string): Promise<void> {
  const events = await EventStore.open({ root });
  // Two cited runs, two clean runs that did not cite the domain.
  for (let i = 0; i < 4; i++) {
    const cited = i < 2;
    await events.append(
      sampleRun({
        run_id: `run-${i}`,
        query: `query ${i}`,
        started_at: `2026-11-0${i + 1}T10:00:00.000Z`,
        platform: i % 2 === 0 ? "openai" : "claude",
        citations: [
          makeCitationRecord({
            url: cited ? "https://automatelab.tech/p" : "https://competitor.example/x",
            position: 1,
          }),
        ],
        sources_seen: [
          makeSourceSeen("https://automatelab.tech/p", 1, "search_result"),
          makeSourceSeen("https://automatelab.tech/read-only", 2, "search_result"),
        ],
        status: "ok",
      }),
    );
  }

  const official = await OfficialStore.open({ root });
  await official.importRows({
    property: "sc-domain:automatelab.tech",
    sourceFile: "gsc.csv",
    rows: [
      { platform: "google_search", date: "2026-11-01", metric: "impressions", dimension: "page", dimension_value: "/a", value: 120, metric_available: true, raw_row: {} },
      { platform: "google_search", date: "2026-11-02", metric: "impressions", dimension: "page", dimension_value: "/b", value: 80, metric_available: true, raw_row: {} },
      { platform: "bing", date: "2026-11-01", metric: "citations", dimension: "page", dimension_value: "/a", value: 7, metric_available: true, raw_row: {} },
    ],
  });

  await referralsImport({
    csv_content: [
      "date,source,medium,sessions,conversions",
      "2026-11-01,chatgpt.com,referral,100,4",
      "2026-11-02,perplexity.ai,referral,50,1",
    ].join("\n"),
    root,
  });

  const crawler = await CrawlerStore.open({ root });
  await crawler.importRows({
    records: [
      {
        date: "2026-11-01",
        bot: "GPTBot",
        bot_family: "openai",
        bot_verified: true,
        ua: "GPTBot/1.0",
        ip: "20.171.207.1",
        method: "GET",
        path: "/p",
        status: 200,
        bytes: 100,
        requests: 1,
        source_system: "nginx",
        source_file: "access.log",
        dedupe_source: "line-1",
      },
      {
        date: "2026-11-02",
        bot: "GPTBot",
        bot_family: "openai",
        bot_verified: false,
        ua: "GPTBot/1.0",
        ip: "1.2.3.4",
        method: "GET",
        path: "/read-only",
        status: 200,
        bytes: 100,
        requests: 1,
        source_system: "nginx",
        source_file: "access.log",
        dedupe_source: "line-2",
      },
    ],
  });
}

describe("CI-060 report_ai_visibility — four measured layers, one honest report", () => {
  it("measures L1/L2/L4/L5 and reports L3 as not configured", async () => {
    const root = await makeTempRoot();
    await seedEverything(root);

    const report = await reportAiVisibility({ domain: "automatelab.tech", root });

    expect(report.layers.map((l) => l.id)).toEqual(["L1", "L2", "L3", "L4", "L5"]);
    const byId = new Map(report.layers.map((l) => [l.id, l]));
    expect(byId.get("L1")!.status).toBe("measured");
    expect(byId.get("L2")!.status).toBe("measured");
    expect(byId.get("L3")!.status).toBe("not configured");
    expect(byId.get("L3")!.figures).toEqual([]);
    expect(byId.get("L4")!.status).toBe("measured");
    expect(byId.get("L5")!.status).toBe("measured");
    expect(report.layers_measured).toBe(4);
    expect(report.layers_total).toBe(5);
  });

  it("labels every figure with a data class, method, sample size and caveats", async () => {
    const root = await makeTempRoot();
    await seedEverything(root);

    const report = await reportAiVisibility({ domain: "automatelab.tech", root });
    expect(report.figures.length).toBeGreaterThan(0);

    for (const figure of report.figures) {
      expect(["reported", "observed", "estimated"]).toContain(figure.data_class);
      expect(figure.method.length).toBeGreaterThan(10);
      expect(Number.isInteger(figure.sample_size)).toBe(true);
      expect(Array.isArray(figure.caveats)).toBe(true);
      // A number with no denominator is not allowed.
      if (figure.value !== null) expect(figure.sample_size).toBeGreaterThan(0);
      // L3 never contributes a figure.
      expect(figure.layer).not.toBe("L3");
    }
  });

  it("matches the fixture snapshot (ids, layers, data classes)", async () => {
    const root = await makeTempRoot();
    await seedEverything(root);

    const report = await reportAiVisibility({ domain: "automatelab.tech", root });
    expect(
      report.figures.map((f) => [f.id, f.layer, f.data_class, f.unit]).sort(),
    ).toEqual(
      [
        ["l1.ai_impressions", "L1", "reported", "count"],
        ["l1.reported_citations", "L1", "reported", "count"],
        ["l2.claude.read_not_cited", "L2", "observed", "fraction"],
        ["l2.observed_citation_rate", "L2", "observed", "fraction"],
        ["l2.openai.read_not_cited", "L2", "observed", "fraction"],
        ["l4.ai_referral_conversion_rate", "L4", "observed", "fraction"],
        ["l4.ai_referral_sessions", "L4", "observed", "count"],
        ["l5.ai_crawler_requests", "L5", "observed", "count"],
        ["l5.ip_verified_share", "L5", "observed", "fraction"],
      ].sort(),
    );
  });

  it("computes the observed citation rate from clean runs only", async () => {
    const root = await makeTempRoot();
    await seedEverything(root);

    const report = await reportAiVisibility({ domain: "automatelab.tech", root });
    const rate = report.figures.find((f) => f.id === "l2.observed_citation_rate")!;
    expect(rate.value).toBe(0.5);
    expect(rate.sample_size).toBe(4);
  });

  it("always includes the 'what this does not tell you' section", async () => {
    const root = await makeTempRoot();
    const report = await reportAiVisibility({ root });
    expect(report.what_this_does_not_tell_you.length).toBeGreaterThanOrEqual(5);
    // An empty store is structurally complete, not an error.
    expect(report.layers_measured).toBe(0);
    expect(report.caveats.join(" ")).toMatch(/no layer has data/i);
  });

  it("keeps denominators in the structured channel (output schema declares them)", async () => {
    const root = await makeTempRoot();
    await seedEverything(root);

    const report = await reportAiVisibility({ domain: "automatelab.tech", root });
    const structured = z.object(TOOL_OUTPUT_SCHEMAS.report_ai_visibility!).parse(report) as typeof report;
    expect(structured.figures).toHaveLength(report.figures.length);
    for (const figure of structured.figures) {
      expect(figure.sample_size).toBeTypeOf("number");
      expect(figure.data_class).toBeDefined();
      expect(figure.method).toBeTruthy();
    }
  });
});
