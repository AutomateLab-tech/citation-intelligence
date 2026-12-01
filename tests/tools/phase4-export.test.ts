import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { exportDataset, toCsv } from "../../src/tools/export-dataset.js";
import { referralsImport } from "../../src/tools/referrals-import.js";
import { EventStore } from "../../src/lib/store/index.js";
import { OfficialStore } from "../../src/lib/store/official.js";
import { sampleRun } from "../store/fixtures.js";
import { makeCitationRecord, makeSourceSeen } from "../../src/adapters/contract.js";

const tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ci-phase4-export-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function seed(root: string): Promise<void> {
  const events = await EventStore.open({ root });
  for (let i = 0; i < 4; i++) {
    await events.append(
      sampleRun({
        run_id: `run-${i}`,
        query: `query ${i}`,
        started_at: `2026-11-0${i + 1}T10:00:00.000Z`,
        citations: [makeCitationRecord({ url: `https://automatelab.tech/p${i}`, position: 1 })],
        sources_seen: [makeSourceSeen(`https://automatelab.tech/p${i}`, 1, "search_result")],
      }),
    );
  }
  const official = await OfficialStore.open({ root });
  await official.importRows({
    property: "example.com",
    sourceFile: "bing.csv",
    rows: [
      { platform: "bing", date: "2026-11-01", metric: "citations", dimension: "page", dimension_value: "/a", value: 3, metric_available: true, raw_row: {} },
    ],
  });
  await referralsImport({
    csv_content: "date,source,medium,sessions,conversions\n2026-11-01,chatgpt.com,referral,10,1",
    root,
  });
}

describe("CI-061 export_dataset", () => {
  it("re-imports the exported runs JSONL into a fresh store with identical row counts", async () => {
    const root = await makeTempRoot();
    await seed(root);
    const dest = join(root, "out");

    const result = await exportDataset({ tables: ["runs", "queries", "sources_seen", "citations"], format: "jsonl", dest_dir: dest, root });
    expect(result.total_rows).toBe(4 + 4 + 4 + 4);

    const runsFile = result.tables.find((t) => t.table === "runs")!;
    const lines = (await readFile(runsFile.path, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(4);

    const freshRoot = join(root, "fresh");
    const fresh = await EventStore.open({ root: freshRoot });
    for (const line of lines) await fresh.append(JSON.parse(line));

    expect(fresh.stats().runs).toBe(4);
    const replayed = fresh.getRun("run-2")!;
    expect(replayed.query).toBe("query 2");
    expect(replayed.citations).toHaveLength(1);
    expect(replayed.sources_seen).toHaveLength(1);
  });

  it("exports the six core tables by default and reports row counts", async () => {
    const root = await makeTempRoot();
    await seed(root);

    const result = await exportDataset({ dest_dir: join(root, "out"), root });
    expect(result.tables.map((t) => t.table).sort()).toEqual(
      ["citations", "official_metrics", "queries", "referrals", "runs", "sources_seen"],
    );
    // official_metrics has 1 row, referrals has 1 row.
    expect(result.tables.find((t) => t.table === "official_metrics")!.rows).toBe(1);
    expect(result.tables.find((t) => t.table === "referrals")!.rows).toBe(1);
  });

  it("writes a CSV header and escapes commas and quotes", async () => {
    const root = await makeTempRoot();
    await seed(root);

    const result = await exportDataset({ tables: ["citations"], format: "csv", dest_dir: join(root, "out"), root });
    const body = await readFile(result.tables[0]!.path, "utf8");
    expect(body.split("\n")[0]).toBe("run_id,platform,started_at,url,domain,title,position,span_start,span_end,page_age");

    expect(toCsv([{ a: 'has,"comma"', b: null }])).toBe('a,b\n"has,""comma""",\n');
  });

  it("windows the export by date", async () => {
    const root = await makeTempRoot();
    await seed(root);

    const result = await exportDataset({ tables: ["runs"], start: "2026-11-03", dest_dir: join(root, "out"), root });
    expect(result.tables[0]!.rows).toBe(2);
    expect(result.window).toEqual({ start: "2026-11-03", end: "" });
  });
});
