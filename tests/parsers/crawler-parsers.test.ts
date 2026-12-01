import { describe, expect, it } from "vitest";
import {
  parseClfTimestamp,
  parseCombinedLog,
} from "../../src/lib/parsers/combined-log.js";
import { parseCloudflareCsv } from "../../src/lib/parsers/cloudflare.js";
import {
  normalizeCloudflareGraphqlResponse,
  cloudflareRowsToHitInputs,
  CLOUDFLARE_GRAPHQL_NOTE,
  fetchCloudflareAiCrawlAnalytics,
} from "../../src/lib/connectors/cloudflare.js";

describe("CI-041 combined access log parser", () => {
  it("parses nginx combined lines including timezone conversion", () => {
    const raw = [
      `1.2.3.4 - - [28/Nov/2026:13:55:36 +0000] "GET /blog/x HTTP/1.1" 200 2326 "https://www.google.com/" "Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://docs.perplexity.ai/guides/bots)"`,
      `5.6.7.8 - - [28/Nov/2026:06:00:00 -0800] "GET /blog/y HTTP/1.1" 200 512 "-" "Mozilla/5.0 (compatible; GPTBot/1.0; +https://openai.com/gptbot)"`,
    ].join("\n");

    const result = parseCombinedLog(raw);
    expect(result.warnings).toEqual([]);
    expect(result.hits).toHaveLength(2);

    const first = result.hits[0]!;
    expect(first.ip).toBe("1.2.3.4");
    expect(first.path).toBe("/blog/x");
    expect(first.status).toBe(200);
    expect(first.bytes).toBe(2326);
    expect(first.date).toBe("2026-11-28");
    expect(first.ua).toContain("PerplexityBot");

    // -0800 06:00 == 14:00 UTC, same day
    expect(result.hits[1]!.timestamp).toBe("2026-11-28T14:00:00.000Z");
  });

  it("handles missing referer/ua fields and '-' bytes", () => {
    const raw = `9.9.9.9 - alice [30/Nov/2026:23:59:59 +0100] "HEAD /health HTTP/1.1" 204 -`;
    const result = parseCombinedLog(raw);
    expect(result.hits).toHaveLength(1);
    const hit = result.hits[0]!;
    expect(hit.bytes).toBeNull();
    expect(hit.referer).toBeNull();
    expect(hit.ua).toBe("");
    expect(hit.method).toBe("HEAD");
  });

  it("skips malformed lines with a warning, never guesses", () => {
    const raw = ["this is not a log line", '1.1.1.1 - - [garbage] "GET / HTTP/1.1" 200 1 "-" "x"'].join("\n");
    const result = parseCombinedLog(raw);
    expect(result.hits).toHaveLength(0);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toContain("does not match combined log format");
    expect(result.warnings[1]).toContain("unparseable timestamp");
  });

  it("parses CLF timestamps across timezone offsets", () => {
    expect(parseClfTimestamp("28/Nov/2026:13:55:36 +0000")).toBe("2026-11-28T13:55:36.000Z");
    expect(parseClfTimestamp("28/Nov/2026:13:55:36 +0530")).toBe("2026-11-28T08:25:36.000Z");
    expect(parseClfTimestamp("not a timestamp")).toBeNull();
  });
});

describe("CI-041/CI-043 Cloudflare CSV and GraphQL connector", () => {
  it("parses a Cloudflare CSV export with aliased columns and epoch dates", () => {
    const csv = [
      "Timestamp,Client IP,URL,HTTP Method,Status,User Agent",
      "2026-11-28T10:00:00Z,52.1.2.3,https://example.com/a,GET,200,Mozilla/5.0 (compatible; ClaudeBot/1.0)",
      "2026-11-28T10:05:00Z,52.1.2.4,https://example.com/b,GET,403,Googlebot/2.1",
    ].join("\n");

    const result = parseCloudflareCsv(csv);
    expect(result.warnings).toEqual([]);
    expect(result.hits).toHaveLength(2);
    expect(result.hits[0]!.ua).toContain("ClaudeBot");
    expect(result.hits[1]!.status).toBe(403);
  });

  it("skips rows without a date rather than inventing one", () => {
    const csv = ["Timestamp,URL,User Agent", ",https://example.com/a,ClaudeBot/1.0"].join("\n");
    const result = parseCloudflareCsv(csv);
    expect(result.hits).toHaveLength(0);
    expect(result.warnings.some((w) => w.includes("invalid date"))).toBe(true);
  });

  it("normalises a mocked GraphQL response into crawl rows (CI-043 done test)", () => {
    const mocked = {
      data: {
        viewer: {
          zones: [
            {
              aiCrawlAnalytics: {
                rows: [
                  { dimensions: { datetime: "2026-11-28T00:00:00Z", botName: "GPTBot", requestPath: "/a" }, count: 12 },
                  { dimensions: { datetime: "2026-11-28T00:00:00Z", botName: "ClaudeBot", requestPath: "/b" }, count: 3 },
                ],
              },
            },
          ],
        },
      },
    };

    const { rows, warnings } = normalizeCloudflareGraphqlResponse(mocked);
    expect(warnings).toEqual([]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ date: "2026-11-28", bot: "GPTBot", requests: 12, path: "/a" });

    const inputs = cloudflareRowsToHitInputs(rows, "zone123");
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toMatchObject({
      requests: 12,
      source_system: "cloudflare",
      bot_verified: false,
    });
  });

  it("live GraphQL call is gated behind the opt-in flag", async () => {
    await expect(
      fetchCloudflareAiCrawlAnalytics({ apiToken: "t", zoneId: "z", since: "2026-11-01T00:00:00Z" }),
    ).rejects.toThrow(CLOUDFLARE_GRAPHQL_NOTE);
  });
});
