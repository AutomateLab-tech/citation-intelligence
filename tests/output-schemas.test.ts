import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  amICitedOutputShape,
  citationTrendOutputShape,
  crawlerAccessAuditOutputShape,
  runPanelOutputShape,
  visibilityReportOutputShape,
} from "../src/output-schemas.js";

/**
 * Gate G3: no tool returns a bare percentage without `sample_size`.
 *
 * The MCP SDK validates `structuredContent` against these published schemas,
 * and zod objects drop undeclared keys while validating. A rate field added to
 * a tool but missing from its output schema would therefore silently lose its
 * denominator in the structured channel. These tests fail when that happens.
 */

describe("output schemas keep the G3 sample_size contract", () => {
  it("am_i_cited: summary and per-engine rows retain sample_size", () => {
    const parsed = z.object(amICitedOutputShape).parse({
      domain: "example.com",
      mode: "multi_engine",
      fetched_at: "2026-11-30T10:00:00Z",
      engines: [
        { engine: "openai", ok: true, queries_cited: 3, citation_rate: 0.3, sample_size: 10 },
      ],
      summary: {
        queries_total: 10,
        queries_cited: 3,
        citation_rate: 0.3,
        sample_size: 10,
      },
    });

    expect(parsed.engines![0]!.sample_size).toBe(10);
    expect(parsed.summary!.sample_size).toBe(10);
  });

  it("panel_run: snapshot summary retains sample_size", () => {
    const parsed = z.object(runPanelOutputShape).parse({
      saved_to: "/tmp/snapshot.json",
      snapshot: {
        panel: "default",
        domain: "example.com",
        engine: "openai",
        taken_at: "2026-11-30T10:00:00Z",
        per_query: [],
        summary: {
          queries_total: 2,
          queries_cited: 1,
          citation_rate: 0.5,
          sample_size: 2,
        },
      },
    });

    expect(parsed.snapshot.summary.sample_size).toBe(2);
  });

  it("citations_trend: each series point retains sample_size", () => {
    const parsed = z.object(citationTrendOutputShape).parse({
      panel: "default",
      snapshots: 1,
      series: [
        {
          taken_at: "2026-11-30T10:00:00Z",
          engine: "openai",
          queries_total: 4,
          queries_cited: 1,
          citation_rate: 0.25,
          sample_size: 4,
        },
      ],
      query_deltas: [],
    });

    expect(parsed.series[0]!.sample_size).toBe(4);
  });

  it("report_visibility: summary retains both denominators", () => {
    const parsed = z.object(visibilityReportOutputShape).parse({
      summary: {
        domain: "example.com",
        engine: "openai",
        generated_at: "2026-11-30T10:00:00Z",
        queries_total: 10,
        queries_cited: 4,
        citation_rate: 40,
        share_of_voice: 12.5,
        sample_size: 10,
        share_of_voice_sample: 80,
        average_rank: 2,
        average_sentiment: null,
        sentiment_breakdown: { positive: 0, neutral: 0, negative: 0 },
      },
      top_domains: [],
      per_query: [],
    });

    expect(parsed.summary.sample_size).toBe(10);
    expect(parsed.summary.share_of_voice_sample).toBe(80);
  });

  it("audit_crawler_access: probe evidence and the observed block survive validation", () => {
    const parsed = z.object(crawlerAccessAuditOutputShape).parse({
      url: "https://example.com/a",
      robots_url: "https://example.com/robots.txt",
      robots_status: 200,
      robots_present: true,
      robots_error: null,
      fetched_at: "2026-11-30T10:00:00Z",
      bots: [
        {
          name: "PerplexityBot",
          ua_token: "PerplexityBot",
          operator: "Perplexity",
          purpose: "Perplexity index",
          robots_allowed: true,
          robots_rule: null,
          fetch_status: 200,
          fetch_ok: true,
          fetch_error: null,
          verdict: "allowed",
          evidence: "simulated",
        },
      ],
      summary: { total: 1, allowed: 1, blocked: 0, unknown: 0 },
      evidence: {
        simulated: {
          total: 1,
          allowed: 1,
          blocked: 0,
          unknown: 0,
          method: "robots.txt parse + live GET",
          note: "probes simulate the bot's request",
        },
        observed: {
          available: true,
          data_class: "observed",
          window: { start: "2026-11-28", end: "2026-11-28" },
          hits_by_bot: [
            {
              bot: "PerplexityBot",
              requests: 2,
              verified_requests: 0,
              ua_only_requests: 2,
              paths: 1,
              last_seen: "2026-11-28",
              bot_verified: false,
            },
          ],
          note: "separate from probes and never summed",
        },
      },
      note: "summary",
    });

    expect(parsed.bots[0]!.evidence).toBe("simulated");
    expect(parsed.evidence.observed.hits_by_bot[0]!.bot_verified).toBe(false);
  });
});
