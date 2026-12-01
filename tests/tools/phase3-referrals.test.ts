import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { referralsImport } from "../../src/tools/referrals-import.js";
import { ReferralStore } from "../../src/lib/store/referrals.js";
import { coverageMatrix } from "../../src/tools/coverage-matrix.js";

const tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ci-phase3-ref-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const GA4_CSV = [
  "Session source/medium,Sessions,Engaged sessions,Conversions",
  "chatgpt.com / referral,120,45,3",
  "perplexity.ai / referral,80,20,1",
  "(direct) / (none),900,100,5",
  "news.ycombinator.com / referral,30,25,0",
].join("\n");

describe("CI-040 referrals_import (layer L4)", () => {
  it("imports, classifies, and is idempotent on re-import (dedupe is file-independent)", async () => {
    const root = await makeTempRoot();

    const first = await referralsImport({
      system: "ga4",
      csv_content: GA4_CSV,
      default_date: "2026-11-28",
      root,
    });
    expect(first.rows_imported).toBe(4);
    expect(first.rows_skipped_duplicate).toBe(0);
    expect(first.summary!.by_class.ai.sessions).toBe(200);
    expect(first.summary!.by_class.other.sessions).toBe(30);
    expect(first.summary!.by_class.unattributed.sessions).toBe(900);
    expect(first.summary!.by_ai_source.map((s) => s.canonical).sort()).toEqual(["ChatGPT", "Perplexity"]);

    // Re-importing the same data from a DIFFERENT file must not double-count.
    const second = await referralsImport({
      system: "ga4",
      csv_content: GA4_CSV.replace("120", "120"), // identical semantics, new file
      default_date: "2026-11-28",
      root,
    });
    expect(second.rows_imported).toBe(0);
    expect(second.rows_skipped_duplicate).toBe(4);

    const store = await ReferralStore.open({ root });
    expect(store.summarize().rows).toBe(4);
    expect(store.summarize({ source_class: "ai" }).sessions).toBe(200);
  });

  it("refuses undated GA4 exports when no default_date is given", async () => {
    const root = await makeTempRoot();
    const res = await referralsImport({ system: "ga4", csv_content: GA4_CSV, root });
    expect(res.rows_imported).toBe(0);
    expect(res.warnings.some((w) => w.includes("no date column"))).toBe(true);
  });

  it("configures L4 in the coverage matrix once data exists", async () => {
    const root = await makeTempRoot();
    const before = await coverageMatrix({ root });
    expect(before.layers.L4_referral_analytics.status).toBe("not configured");

    await referralsImport({ csv_content: GA4_CSV, default_date: "2026-11-28", root });

    const after = await coverageMatrix({ root });
    expect(after.layers.L4_referral_analytics.status).toBe("configured");
  });
});
