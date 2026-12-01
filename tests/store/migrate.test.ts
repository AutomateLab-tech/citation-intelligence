import { afterAll, describe, expect, it } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EventStore } from "../../src/lib/store/index.js";
import { migrateLegacy } from "../../src/lib/store/migrate.js";
import { cleanupRoots, tempRoot } from "./tmp.js";

afterAll(cleanupRoots);

const LEGACY_CACHE = {
  version: 1,
  entries: [
    {
      type: "citation_check",
      engine: "openai",
      query: "best automation platform",
      fetched_at: "2026-10-02T10:00:00.000Z",
      citations: [
        { url: "https://docs.automatelab.tech/a", title: "A", rank: 1 },
        { url: "https://example.com/b", title: "B", rank: 2 },
      ],
      raw_answer: "Automatelab is cited.",
    },
    {
      type: "ai_overview",
      query: "what is ai seo",
      location: "United States",
      hl: "en",
      fetched_at: "2026-10-03T10:00:00.000Z",
      ai_overview_present: true,
      ai_overview_text: "AI SEO is...",
      sources: [{ url: "https://automatelab.tech/blog/ai-seo", rank: 1 }],
    },
  ],
};

const LEGACY_SNAPSHOT = {
  panel: "core",
  domain: "automatelab.tech",
  engine: "perplexity",
  taken_at: "2026-10-04T07:30:00.000Z",
  per_query: [
    {
      query: "best mcp server",
      cited: true,
      rank: 3,
      matching_urls: ["https://automatelab.tech/products/mcp/citation-intelligence/"],
    },
    { query: "unrelated query", cited: false, matching_urls: [] },
  ],
  summary: { queries_total: 2, queries_cited: 1, citation_rate: 0.5 },
};

async function seedLegacy(root: string): Promise<void> {
  await writeFile(join(root, "cache.json"), JSON.stringify(LEGACY_CACHE, null, 2), "utf8");
  const snapshotDir = join(root, "snapshots", "core");
  await mkdir(snapshotDir, { recursive: true });
  await writeFile(
    join(snapshotDir, "2026-10-04T07-30-00-000Z.json"),
    JSON.stringify(LEGACY_SNAPSHOT, null, 2),
    "utf8",
  );
}

describe("migrateLegacy", () => {
  it("imports cache entries and snapshot rows", async () => {
    const root = await tempRoot();
    await seedLegacy(root);

    const report = await migrateLegacy({ root });

    expect(report.cacheRuns).toBe(2);
    expect(report.snapshotRuns).toBe(2); // one cited row, one uncited row
    expect(report.skippedFiles).toBe(0);

    const store = await EventStore.open({ root });
    expect(store.stats().runs).toBe(4);
  });

  it("is idempotent on a second run", async () => {
    const root = await tempRoot();
    await seedLegacy(root);
    await migrateLegacy({ root });

    const second = await migrateLegacy({ root });
    expect(second.cacheRuns).toBe(0);
    expect(second.snapshotRuns).toBe(0);
    expect(second.alreadyPresent).toBe(4);

    const store = await EventStore.open({ root });
    expect(store.stats().runs).toBe(4);
  });

  it("maps legacy engines onto the measurement taxonomy", async () => {
    const root = await tempRoot();
    await seedLegacy(root);
    await migrateLegacy({ root });

    const store = await EventStore.open({ root });
    const openai = store.listRuns({ platform: "openai" })[0]!;
    expect(openai.surface).toBe("api");
    expect(openai.capture_method).toBe("api");

    const overview = store.listRuns({ platform: "google_ai_overview" })[0]!;
    expect(overview.surface).toBe("serp_capture");
    expect(overview.capture_method).toBe("serpapi");

    const perplexity = store.listRuns({ platform: "perplexity" })[0]!;
    expect(perplexity.panel_id).toBe("core");
  });

  it("records the citation domain and position", async () => {
    const root = await tempRoot();
    await seedLegacy(root);
    await migrateLegacy({ root });

    const store = await EventStore.open({ root });
    const hits = store.citationsFor("automatelab.tech");
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits.some((h) => h.position === 3)).toBe(true);
  });

  it("marks uncited snapshot rows as observations, not as gaps in the data", async () => {
    const root = await tempRoot();
    await seedLegacy(root);
    await migrateLegacy({ root });

    const store = await EventStore.open({ root });
    const uncited = store.listRuns().filter((r) => r.query === "unrelated query");
    expect(uncited).toHaveLength(1);
    expect(uncited[0]!.citations).toEqual([]);
    expect(uncited[0]!.status).toBe("ok");
  });

  it("never rewrites the legacy files", async () => {
    const root = await tempRoot();
    await seedLegacy(root);
    const before = await readFile(join(root, "cache.json"), "utf8");

    await migrateLegacy({ root });

    const after = await readFile(join(root, "cache.json"), "utf8");
    expect(after).toBe(before);
  });

  it("survives a corrupt cache file", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "cache.json"), "{ broken", "utf8");

    const report = await migrateLegacy({ root });
    expect(report.cacheRuns).toBe(0);
    expect(report.skippedFiles).toBe(1);
    expect(report.warnings.join(" ")).toMatch(/not valid JSON/);
  });

  it("is a no-op on an empty root", async () => {
    const root = await tempRoot();
    const report = await migrateLegacy({ root });
    expect(report.cacheRuns).toBe(0);
    expect(report.snapshotRuns).toBe(0);
    expect(report.warnings).toEqual([]);
  });
});
