import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseBingAiPerformanceCsv } from "../../src/lib/parsers/bing-ai-performance.js";
import { parseGscGenAiCsv } from "../../src/lib/parsers/gsc-genai.js";
import { officialImport } from "../../src/tools/official-import.js";
import { officialQuery } from "../../src/tools/official-query.js";

const tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ci-official-test-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

describe("CI-024 Official CSV parsers (6 fixtures each)", () => {
  describe("Bing AI Performance parser", () => {
    it("1. parses clean CSV with grounding_query", () => {
      const csv = [
        "Date,Grounding Query,Page,Citations",
        "2026-11-01,mcp citation tracking,https://automatelab.tech/blog/mcp/,12",
        "2026-11-02,ai seo mcp,https://automatelab.tech/products/mcp/ai-seo/,7",
      ].join("\n");
      const res = parseBingAiPerformanceCsv(csv);
      expect(res.warnings).toEqual([]);
      expect(res.rows).toHaveLength(2);
      expect(res.rows[0]!.dimension).toBe("grounding_query");
      expect(res.rows[0]!.dimension_value).toBe("mcp citation tracking");
      expect(res.rows[0]!.metric).toBe("citations");
      expect(res.rows[0]!.value).toBe(12);
    });

    it("2. handles renamed columns via alias table", () => {
      const csv = [
        "Day,Key Phrase,Cited URL,Citation Count",
        "2026-11-03,n8n webhook error,https://automatelab.tech/blog/n8n/,5",
      ].join("\n");
      const res = parseBingAiPerformanceCsv(csv);
      expect(res.warnings).toEqual([]);
      expect(res.rows).toHaveLength(1);
      expect(res.rows[0]!.dimension_value).toBe("n8n webhook error");
    });

    it("3. preserves raw_row when extra columns are present", () => {
      const csv = [
        "Date,Page,Citations,Extra_Col",
        "2026-11-04,https://automatelab.tech/a,3,foo",
      ].join("\n");
      const res = parseBingAiPerformanceCsv(csv);
      expect(res.rows).toHaveLength(1);
      expect(res.rows[0]!.dimension).toBe("page");
      expect(res.rows[0]!.raw_row["Extra_Col"]).toBe("foo");
    });

    it("4. rejects row with missing date and emits warning without crashing", () => {
      const csv = [
        "Date,Grounding Query,Citations",
        ",missing date query,4",
        "2026-11-05,valid query,9",
      ].join("\n");
      const res = parseBingAiPerformanceCsv(csv);
      expect(res.rows).toHaveLength(1);
      expect(res.warnings).toHaveLength(1);
      expect(res.warnings[0]).toMatch(/missing or invalid date/i);
    });

    it("5. parses duplicate rows cleanly (store handles dedupe)", () => {
      const csv = [
        "Date,Grounding Query,Citations",
        "2026-11-05,dup query,4",
        "2026-11-05,dup query,4",
      ].join("\n");
      const res = parseBingAiPerformanceCsv(csv);
      expect(res.rows).toHaveLength(2);
    });

    it("6. handles empty file without throwing", () => {
      const res = parseBingAiPerformanceCsv("");
      expect(res.rows).toEqual([]);
      expect(res.warnings.length).toBeGreaterThan(0);
    });
  });

  describe("GSC Generative AI parser", () => {
    it("1. parses clean CSV as impressions only (never citations)", () => {
      const csv = [
        "Date,Page,Impressions",
        "2026-11-01,https://automatelab.tech/blog/mcp/,420",
      ].join("\n");
      const res = parseGscGenAiCsv(csv);
      expect(res.warnings).toEqual([]);
      expect(res.rows).toHaveLength(1);
      expect(res.rows[0]!.metric).toBe("impressions");
      expect(res.rows[0]!.metric_available).toBe(true);
      expect(res.rows.some((r) => r.metric === "citations")).toBe(false);
    });

    it("2. handles renamed columns (Day, Top pages, Impr)", () => {
      const csv = [
        "Day,Top pages,Impr",
        "2026-11-02,https://automatelab.tech/tools/,150",
      ].join("\n");
      const res = parseGscGenAiCsv(csv);
      expect(res.rows).toHaveLength(1);
      expect(res.rows[0]!.dimension).toBe("page");
      expect(res.rows[0]!.value).toBe(150);
    });

    it("3. marks unexpected Clicks column with metric_available=false", () => {
      const csv = [
        "Date,Page,Impressions,Clicks",
        "2026-11-03,https://automatelab.tech/a,100,5",
      ].join("\n");
      const res = parseGscGenAiCsv(csv);
      expect(res.rows).toHaveLength(2);
      const clicksRow = res.rows.find((r) => r.metric === "clicks");
      expect(clicksRow?.metric_available).toBe(false);
    });

    it("4. skips row with missing date and warns", () => {
      const csv = [
        "Date,Page,Impressions",
        "not-a-date,https://automatelab.tech/a,100",
        "2026-11-04,https://automatelab.tech/b,200",
      ].join("\n");
      const res = parseGscGenAiCsv(csv);
      expect(res.rows).toHaveLength(1);
      expect(res.warnings).toHaveLength(1);
    });

    it("5. handles duplicate rows without crashing", () => {
      const csv = [
        "Date,Country,Impressions",
        "2026-11-04,USA,200",
        "2026-11-04,USA,200",
      ].join("\n");
      const res = parseGscGenAiCsv(csv);
      expect(res.rows).toHaveLength(2);
    });

    it("6. handles empty file without throwing", () => {
      const res = parseGscGenAiCsv("Date,Impressions\n");
      expect(res.rows).toEqual([]);
      expect(res.warnings.length).toBeGreaterThan(0);
    });
  });
});

describe("Gate G2: official_import & official_query", () => {
  it("re-importing the same Bing CSV is idempotent", async () => {
    const root = await makeTempRoot();
    const csv = [
      "Date,Grounding Query,Citations",
      "2026-11-01,mcp server,10",
      "2026-11-02,ai seo,4",
    ].join("\n");

    const first = await officialImport({
      platform: "auto",
      property: "https://automatelab.tech/",
      csv_content: csv,
      root,
    });
    expect(first.platform).toBe("bing");
    expect(first.rows_imported).toBe(2);

    const second = await officialImport({
      platform: "auto",
      property: "https://automatelab.tech/",
      csv_content: csv,
      root,
    });
    expect(second.rows_imported).toBe(0);
    expect(second.rows_skipped_duplicate).toBe(2);
  });

  it("GSC Gen AI import cannot be queried as citations and includes required caveat", async () => {
    const root = await makeTempRoot();
    const csv = [
      "Date,Page,Impressions",
      "2026-11-01,https://automatelab.tech/blog/mcp/,300",
    ].join("\n");

    const imp = await officialImport({
      platform: "auto",
      property: "sc-domain:automatelab.tech",
      csv_content: csv,
      root,
    });
    expect(imp.platform).toBe("google_search");
    expect(imp.rows_imported).toBe(1);

    await expect(
      officialQuery({ platform: "google_search", metric: "citations", root }),
    ).rejects.toThrow(/impressions only/i);

    const res = await officialQuery({ platform: "google_search", root });
    expect(res.data_class).toBe("reported");
    expect(res.caveats).toContain("impressions only; no query or citation dimension available");
    expect(res.envelopes[0]!.data_class).toBe("reported");
  });
});
