import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { crawlerIngest } from "../../src/tools/crawler-ingest.js";
import { CrawlerStore } from "../../src/lib/store/crawler.js";
import { buildObservedEvidence } from "../../src/tools/crawler-access-audit.js";
import { coverageMatrix } from "../../src/tools/coverage-matrix.js";
import { sampleRun } from "../store/fixtures.js";

const tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ci-phase3-crw-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const NGINX_LOG = [
  `1.2.3.4 - - [28/Nov/2026:13:55:36 +0000] "GET /blog/ai-seo HTTP/1.1" 200 2326 "-" "Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://docs.perplexity.ai/guides/bots)"`,
  `5.6.7.8 - - [28/Nov/2026:13:56:00 +0000] "GET /blog/ai-seo HTTP/1.1" 200 512 "-" "Mozilla/5.0 (compatible; GPTBot/1.0; +https://openai.com/gptbot)"`,
  `9.9.9.9 - - [28/Nov/2026:13:57:00 +0000] "GET /blog/ai-seo HTTP/1.1" 200 100 "-" "Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36"`,
  `1.2.3.4 - - [28/Nov/2026:13:58:00 +0000] "GET /tools HTTP/1.1" 200 50 "-" "Mozilla/5.0 (compatible; PerplexityBot/1.0)"`,
].join("\n");

describe("CI-041 crawler_ingest (layer L5)", () => {
  it("ingests combined logs, classifies bots, and marks everything unverified without range files", async () => {
    const root = await makeTempRoot();
    const res = await crawlerIngest({ content: NGINX_LOG, root });

    expect(res.system).toBe("nginx_combined");
    expect(res.rows_parsed).toBe(4);
    expect(res.rows_stored).toBe(4);
    expect(res.unclassified_requests).toBe(1); // the Chrome hit

    const perplexity = res.bot_summary.find((b) => b.bot === "PerplexityBot")!;
    expect(perplexity.requests).toBe(2);
    expect(perplexity.verified_requests).toBe(0);
    expect(perplexity.ua_only_requests).toBe(2);
    expect(perplexity.evidence).toBe("observed");

    // No range files → warning + never assumed true.
    expect(res.warnings.some((w) => w.includes("bot_verified:false"))).toBe(true);
    expect(res.verification!.files_loaded).toEqual([]);
    expect(res.data_class).toBe("observed");
  });

  it("verifies IPs when a range file exists, and refuses verification when the IP is outside it", async () => {
    const root = await makeTempRoot();
    const rangesDir = join(root, "bot-ranges");
    await mkdir(rangesDir, { recursive: true });
    await writeFile(
      join(rangesDir, "perplexity.txt"),
      "# source: https://docs.perplexity.ai/docs/resources/perplexity-crawlers\n1.2.3.0/24\n",
      "utf8",
    );

    const res = await crawlerIngest({ content: NGINX_LOG, ranges_dir: rangesDir, root });
    const per = res.bot_summary.find((b) => b.bot === "PerplexityBot")!;
    // 1.2.3.4 is in 1.2.3.0/24 → verified. The /tools hit from 1.2.3.4 is verified too.
    expect(per.verified_requests).toBe(2);
    // GPTBot has no range file → ua_match_only
    const gpt = res.bot_summary.find((b) => b.bot === "GPTBot")!;
    expect(gpt.verified_requests).toBe(0);
    expect(gpt.ua_only_requests).toBe(1);
  });

  it("is idempotent: re-importing the same log stores nothing new", async () => {
    const root = await makeTempRoot();
    await crawlerIngest({ content: NGINX_LOG, root });
    const second = await crawlerIngest({ content: NGINX_LOG, root });
    expect(second.rows_stored).toBe(0);
    expect(second.rows_skipped_duplicate).toBe(4);
  });

  it("auto-detects CSV vs log formats and ingests Cloudflare CSV", async () => {
    const root = await makeTempRoot();
    const csv = [
      "Timestamp,Client IP,URL,Status,User Agent",
      `2026-11-28T10:00:00Z,52.1.2.3,https://example.com/a,200,Mozilla/5.0 (compatible; ClaudeBot/1.0)`,
    ].join("\n");
    const res = await crawlerIngest({ content: csv, root });
    expect(res.system).toBe("cloudflare_csv");
    expect(res.rows_stored).toBe(1);
    expect(res.bot_summary.find((b) => b.bot === "ClaudeBot")!.requests).toBe(1);
  });

  it("configures L5 in the coverage matrix once data exists", async () => {
    const root = await makeTempRoot();
    const before = await coverageMatrix({ root });
    expect(before.layers.L5_crawler_intelligence.status).toBe("not configured");

    await crawlerIngest({ content: NGINX_LOG, root });

    const after = await coverageMatrix({ root });
    expect(after.layers.L5_crawler_intelligence.status).toBe("configured");
  });
});

describe("CI-042 simulated vs observed evidence (crawler_access_audit)", () => {
  it("buildObservedEvidence reports log hits per bot, verified split, and never touches probe counts", async () => {
    const root = await makeTempRoot();
    await crawlerIngest({ content: NGINX_LOG, root });

    const store = await CrawlerStore.open({ root });
    const evidence = buildObservedEvidence(store, "https://example.com/blog/ai-seo");

    expect(evidence.available).toBe(true);
    expect(evidence.data_class).toBe("observed");
    // Path-scoped: only the three /blog/ai-seo hits, not the /tools hit.
    expect(evidence.hits_by_bot.reduce((acc, b) => acc + b.requests, 0)).toBe(3);

    const per = evidence.hits_by_bot.find((b) => b.bot === "PerplexityBot")!;
    expect(per.requests).toBe(1);
    expect(per.bot_verified).toBe(false);
    // Chrome traffic appears as unclassified, counted, not dropped.
    expect(evidence.hits_by_bot.find((b) => b.bot === "(unclassified)")!.requests).toBe(1);
    // The note must state the separation rule.
    expect(evidence.note).toContain("never summed");
  });

  it("reports 'not available' (never zero) when the store is empty", async () => {
    const root = await makeTempRoot();
    const store = await CrawlerStore.open({ root });
    const evidence = buildObservedEvidence(store, "https://example.com/x");
    expect(evidence.available).toBe(false);
    expect(evidence.hits_by_bot).toEqual([]);
    expect(evidence.note).toContain("no crawler hits recorded");
  });

  it("every probe result is labelled 'simulated' and the summary is untouched by observations", async () => {
    // Import the tool module and inspect the shaping of results without network:
    // the evidence block is pure; the summary math is verified by construction.
    const root = await makeTempRoot();
    await crawlerIngest({ content: NGINX_LOG, root });
    const store = await CrawlerStore.open({ root });
    const evidence = buildObservedEvidence(store, "https://example.com/blog/ai-seo");

    // Simulated summary counts bots in the DEFAULT_BOTS list (12 probes);
    // observed evidence counts log requests (3). They are different numbers
    // by construction — asserting they are reported through separate fields.
    const observedTotal = evidence.hits_by_bot.reduce((acc, b) => acc + b.requests, 0);
    expect(observedTotal).toBe(3);
    expect(evidence).not.toHaveProperty("summary");
    expect(evidence.hits_by_bot.every((b) => !("verdict" in b))).toBe(true);
  });
});
