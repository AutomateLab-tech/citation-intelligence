import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { promptsGenerate, panelGapCandidates } from "../../src/tools/prompts-generate.js";
import { EventStore } from "../../src/lib/store/index.js";
import { sampleRun } from "../store/fixtures.js";
import { makeCitationRecord } from "../../src/adapters/contract.js";

const tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ci-phase3-pg-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  delete process.env.SERPAPI_KEY;
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
});

async function seedPanel(root: string): Promise<void> {
  const store = await EventStore.open({ root });

  // Cited for two queries → NOT gap candidates.
  for (const q of ["cited query one", "cited query two"]) {
    await store.append(
      sampleRun({
        run_id: `cited-${q.replace(/ /g, "-")}`,
        query: q,
        started_at: "2026-11-20T10:00:00Z",
        citations: [makeCitationRecord({ url: "https://automatelab.tech/a", position: 1 })],
        status: "ok",
      }),
    );
  }

  // Not cited for three queries → gap candidates.
  await store.append(
    sampleRun({
      run_id: "gap-1",
      query: "how to automate n8n error alerts",
      started_at: "2026-11-21T10:00:00Z",
      platform: "perplexity",
      citations: [makeCitationRecord({ url: "https://competitor.example/a", position: 1 })],
      status: "ok",
    }),
  );
  await store.append(
    sampleRun({
      run_id: "gap-2",
      query: "ghost cms ai publishing workflow",
      started_at: "2026-11-22T10:00:00Z",
      platform: "openai",
      citations: [],
      status: "ok",
    }),
  );
  await store.append(
    sampleRun({
      run_id: "gap-3",
      query: "how to automate n8n error alerts",
      started_at: "2026-11-23T10:00:00Z",
      platform: "claude",
      citations: [],
      status: "ok",
    }),
  );

  // A partial run with an uncited query: excluded from gap candidates (not a clean observation).
  await store.append(
    sampleRun({
      run_id: "gap-partial",
      query: "partial only query",
      started_at: "2026-11-24T10:00:00Z",
      citations: [],
      status: "partial",
    }),
  );
}

describe("CI-052 prompts_generate", () => {
  it("emits only candidates that carry a source; panel gaps dedupe across platforms", async () => {
    const root = await makeTempRoot();
    await seedPanel(root);

    const res = await promptsGenerate({ seed_domain: "automatelab.tech", n: 20, root });

    // No GSC credentials and no SERPAPI_KEY in the test env → only panel_gap.
    expect(res.candidates.length).toBeGreaterThanOrEqual(2);
    for (const candidate of res.candidates) {
      expect(["panel_gap", "gsc_query", "paa"]).toContain(candidate.source);
      expect(candidate.prompt.length).toBeGreaterThan(0);
    }

    const gaps = res.candidates.filter((c) => c.source === "panel_gap");
    const prompts = gaps.map((g) => g.prompt);
    expect(prompts).toContain("how to automate n8n error alerts");
    expect(prompts).toContain("ghost cms ai publishing workflow");

    // The repeated gap query is deduped, and its detail aggregates platforms.
    const repeated = gaps.find((g) => g.prompt === "how to automate n8n error alerts")!;
    expect(repeated.source_detail.tracked_runs_where_domain_not_cited).toBe(2);
    expect(repeated.source_detail.platforms).toEqual(["perplexity", "claude"]);

    // Cited queries and partial-run queries are not candidates.
    expect(prompts).not.toContain("cited query one");
    expect(prompts).not.toContain("partial only query");

    expect(res.notes.some((n) => n.includes("gsc_query source skipped"))).toBe(true);
    expect(res.notes.some((n) => n.includes("paa source skipped"))).toBe(true);
  });

  it("honours the n cap", async () => {
    const root = await makeTempRoot();
    await seedPanel(root);
    const res = await promptsGenerate({ seed_domain: "automatelab.tech", n: 1, root });
    expect(res.candidates).toHaveLength(1);
    expect(res.candidate_count).toBe(1);
  });

  it("panelGapCandidates never returns a candidate without a source field (structural)", async () => {
    const root = await makeTempRoot();
    await seedPanel(root);
    const store = await EventStore.open({ root });
    const candidates = panelGapCandidates(store.dedupedRuns(), "automatelab.tech", 50);
    for (const c of candidates) {
      expect(c.source).toBe("panel_gap");
      expect(c.source_detail).toBeTypeOf("object");
    }
  });
});
