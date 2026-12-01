import { readFile } from "node:fs/promises";
import { z } from "zod";
import { parseReferralCsv } from "../lib/parsers/ga4.js";
import { ReferralStore, type ReferralSourceSystem } from "../lib/store/referrals.js";

export const referralsImportInputSchema = {
  system: z
    .enum(["ga4", "matomo", "csv"])
    .default("csv")
    .describe("Where the CSV came from. Used for provenance labels only; parsing is shared."),
  file_path: z.string().optional().describe("Path to the referral CSV export on disk."),
  csv_content: z.string().optional().describe("Raw CSV content (alternative to file_path)."),
  default_date: z
    .string()
    .optional()
    .describe(
      "ISO date applied to rows when the CSV has no date column (GA4 Traffic acquisition exports have none). Without it, undated rows are skipped rather than guessed.",
    ),
  root: z.string().optional().describe("Optional store root directory override."),
};

const inputSchema = z.object(referralsImportInputSchema);

export async function referralsImport(input: z.infer<typeof inputSchema>) {
  const parsed = inputSchema.parse(input);
  if (!parsed.file_path && !parsed.csv_content) {
    throw new Error("Provide either file_path or csv_content");
  }

  const raw = parsed.csv_content ?? (await readFile(parsed.file_path!, "utf8"));
  const sourceFile = parsed.file_path ?? "<inline-csv>";

  const parseResult = parseReferralCsv(raw, { defaultDate: parsed.default_date });
  if (parseResult.rows.length === 0) {
    return {
      system: parsed.system as ReferralSourceSystem,
      rows_imported: 0,
      rows_skipped_duplicate: 0,
      date_range: { start: null, end: null },
      summary: null,
      warnings: parseResult.warnings.length > 0 ? parseResult.warnings : ["no importable rows found"],
    };
  }

  const store = await ReferralStore.open({ root: parsed.root });
  const summary = await store.importRows({
    rows: parseResult.rows,
    sourceSystem: parsed.system,
    sourceFile,
  });

  const postImport = store.summarize();

  return {
    system: parsed.system as ReferralSourceSystem,
    rows_imported: summary.rows_imported,
    rows_skipped_duplicate: summary.rows_skipped_duplicate,
    date_range: summary.date_range,
    summary: {
      data_class: "observed" as const,
      method: `${parsed.system} CSV import (referral analytics, layer L4)`,
      total_rows: postImport.rows,
      by_class: postImport.by_class,
      by_ai_source: postImport.by_ai_source,
      caveats: [
        "a referral is a session attributed to a known AI host — it is not a citation",
        "most AI-influenced visits carry no referrer and land in 'unattributed', which is never merged into a 'direct' bucket",
        "ambiguous multi-purpose domains (e.g. bing.com, google.com) are counted as 'other', not AI",
      ],
    },
    warnings: parseResult.warnings,
  };
}
