import { readFile } from "node:fs/promises";
import { z } from "zod";
import { parseBingAiPerformanceCsv } from "../lib/parsers/bing-ai-performance.js";
import { parseGscGenAiCsv } from "../lib/parsers/gsc-genai.js";
import { normalizeHeader, parseCsv } from "../lib/parsers/csv.js";
import { OfficialStore, type OfficialPlatform } from "../lib/store/official.js";

export const officialImportInputSchema = {
  platform: z
    .enum(["bing", "google_search", "auto"])
    .default("auto")
    .describe("Official platform ('bing' for Bing AI Performance, 'google_search' for GSC Gen AI, or 'auto' to sniff CSV headers)."),
  property: z
    .string()
    .min(1)
    .describe("Verified property identifier (e.g. 'https://automatelab.tech/' or 'sc-domain:automatelab.tech')."),
  file_path: z
    .string()
    .optional()
    .describe("Path to the exported CSV file on disk."),
  csv_content: z
    .string()
    .optional()
    .describe("Raw CSV content (alternative to file_path)."),
  root: z.string().optional().describe("Optional store root directory override."),
};

const inputSchema = z.object(officialImportInputSchema);

function sniffPlatform(rawCsv: string): OfficialPlatform | null {
  const { headers } = parseCsv(rawCsv);
  const norm = new Set(headers.map(normalizeHeader));
  if (norm.has("grounding_query") || norm.has("citations") || norm.has("citation_count")) {
    return "bing";
  }
  if (norm.has("impressions") || norm.has("impr")) {
    return "google_search";
  }
  return null;
}

export async function officialImport(input: z.infer<typeof inputSchema>) {
  const parsed = inputSchema.parse(input);
  if (!parsed.file_path && !parsed.csv_content) {
    throw new Error("Provide either file_path or csv_content");
  }

  const raw = parsed.csv_content ?? (await readFile(parsed.file_path!, "utf8"));
  const sourceFile = parsed.file_path ?? "<inline-csv>";

  let platform: OfficialPlatform | null =
    parsed.platform === "auto" ? sniffPlatform(raw) : parsed.platform;

  if (!platform) {
    return {
      platform: null,
      property: parsed.property,
      rows_imported: 0,
      rows_skipped_duplicate: 0,
      date_range: { start: null, end: null },
      warnings: ["Could not infer platform from CSV headers; pass platform='bing' or 'google_search'."],
    };
  }

  const parseResult =
    platform === "bing" ? parseBingAiPerformanceCsv(raw) : parseGscGenAiCsv(raw);

  const store = await OfficialStore.open({ root: parsed.root });
  const summary = await store.importRows({
    rows: parseResult.rows,
    property: parsed.property,
    sourceFile,
  });

  return {
    platform,
    property: parsed.property,
    rows_imported: summary.rows_imported,
    rows_skipped_duplicate: summary.rows_skipped_duplicate,
    date_range: summary.date_range,
    warnings: parseResult.warnings,
  };
}
