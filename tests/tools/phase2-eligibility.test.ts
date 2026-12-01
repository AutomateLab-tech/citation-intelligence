import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EventStore } from "../../src/lib/store/index.js";
import { makeCitationRecord, makeSourceSeen } from "../../src/adapters/contract.js";
import { retrievalEligibility } from "../../src/tools/retrieval-eligibility.js";
import { sourcesSeen } from "../../src/tools/sources-seen.js";
import { coverageMatrix } from "../../src/tools/coverage-matrix.js";
import { sampleRun } from "../store/fixtures.js";

const tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ci-phase2-test-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

describe("Gate G2: retrieval_eligibility, sources_seen, coverage_matrix", () => {
  it("computes read-not-cited for OpenAI (9 read / 4 cited -> 5 read-not-cited) and Gemini (0 supports -> 100%)", async () => {
    const root = await makeTempRoot();
    const store = await EventStore.open({ root });

    const openaiSources = Array.from({ length: 9 }, (_, i) =>
      makeSourceSeen(`https://example.com/p${i + 1}`, i + 1, "search_result"),
    );
    const openaiCitations = Array.from({ length: 4 }, (_, i) =>
      makeCitationRecord({ url: `https://example.com/p${i + 1}`, position: i + 1 }),
    );

    const openaiEvent = sampleRun({
      run_id: "oai_1",
      query: "q1",
      platform: "openai",
      surface: "api",
      capture_method: "api",
      started_at: "2026-11-30T10:00:00Z",
      sources_seen: openaiSources,
      citations: openaiCitations,
      status: "ok",
    });

    const geminiEvent = sampleRun({
      run_id: "gem_1",
      query: "q1",
      platform: "gemini",
      surface: "api",
      capture_method: "api",
      started_at: "2026-11-30T10:01:00Z",
      sources_seen: [
        makeSourceSeen("https://automatelab.tech/a", 1, "grounding_chunk"),
        makeSourceSeen("https://automatelab.tech/b", 2, "grounding_chunk"),
      ],
      citations: [],
      status: "ok",
    });

    await store.append(openaiEvent);
    await store.append(geminiEvent);

    const res = await retrievalEligibility({
      platforms: ["openai", "gemini", "perplexity"],
      root,
    });

    const oai = res.results.find((r) => r.platform === "openai");
    expect(oai).toMatchObject({
      supported: true,
      read_count: 9,
      cited_count: 4,
      read_not_cited_count: 5,
    });

    const gem = res.results.find((r) => r.platform === "gemini");
    expect(gem).toMatchObject({
      supported: true,
      read_count: 2,
      cited_count: 0,
      read_not_cited_count: 2,
      read_not_cited_rate: 1,
    });

    const pplx = res.results.find((r) => r.platform === "perplexity");
    expect(pplx).toEqual({
      platform: "perplexity",
      supported: false,
      reason: "no retrieval set verified in Agent API response",
    });
  });

  it("sources_seen preserves rank order and marks cited URLs", async () => {
    const root = await makeTempRoot();
    const store = await EventStore.open({ root });
    const ev = sampleRun({
      run_id: "oai_2",
      query: "q2",
      platform: "openai",
      surface: "api",
      capture_method: "api",
      started_at: "2026-11-30T10:05:00Z",
      sources_seen: [
        makeSourceSeen("https://a.example/2", 2, "open_page"),
        makeSourceSeen("https://a.example/1", 1, "search_result"),
      ],
      citations: [makeCitationRecord({ url: "https://a.example/1", position: 1 })],
      status: "ok",
    });
    await store.append(ev);

    const seen = await sourcesSeen({ run_id: ev.run_id, root });
    expect(seen.total_sources).toBe(2);
    expect(seen.runs[0]!.sources.map((s) => s.rank)).toEqual([1, 2]);
    expect(seen.runs[0]!.sources[0]!.cited).toBe(true);
    expect(seen.runs[0]!.sources[1]!.cited).toBe(false);
  });

  it("coverage_matrix marks all layers as 'not configured' on a clean install", async () => {
    const root = await makeTempRoot();
    const matrix = await coverageMatrix({ root });
    expect(matrix.layers.L1_official_platform_data.status).toBe("not configured");
    expect(matrix.layers.L2_grounded_api_testing.status).toBe("not configured");
    expect(matrix.layers.L3_consumer_ui_serp_capture.status).toBe("not configured");
    expect(matrix.layers.L4_referral_analytics.status).toBe("not configured");
    expect(matrix.layers.L5_crawler_intelligence.status).toBe("not configured");
    expect(matrix.platforms).toHaveLength(6);
  });
});
