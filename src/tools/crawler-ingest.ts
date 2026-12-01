import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { parseCombinedLog, type ParsedLogHit } from "../lib/parsers/combined-log.js";
import { parseCloudflareCsv } from "../lib/parsers/cloudflare.js";
import { BOT_FAMILIES, loadBotRanges, type LoadedBotRanges, type RangeLoadResult } from "../lib/bots/ranges.js";
import { verifyBotHit } from "../lib/bots/verify.js";
import {
  CrawlerStore,
  type CrawlerHitInput,
  type CrawlerSourceSystem,
} from "../lib/store/crawler.js";
import { storePaths } from "../lib/store/paths.js";

export const crawlerIngestInputSchema = {
  system: z
    .enum(["nginx_combined", "apache_combined", "cloudflare_csv", "auto"])
    .default("auto")
    .describe(
      "Log format. 'auto' sniffs: combined-log-shaped lines vs a CSV with a header row.",
    ),
  file_path: z.string().optional().describe("Path to the access log or Cloudflare CSV export on disk."),
  content: z.string().optional().describe("Raw log/CSV content (alternative to file_path)."),
  verify_ips: z
    .boolean()
    .default(true)
    .describe(
      "Verify bot IPs against published range files. When no range file exists for a bot, hits are reported bot_verified:false (user-agent match only) — never assumed true.",
    ),
  ranges_dir: z
    .string()
    .optional()
    .describe(
      "Directory of published bot range files (e.g. openai.txt, googlebot.txt). Defaults to <root>/bot-ranges. See the output's verification block for the first-party URLs to fetch each list from.",
    ),
  root: z.string().optional().describe("Optional store root directory override."),
};

const inputSchema = z.object(crawlerIngestInputSchema);

const COMBINED_SNIFF = /^\S+ \S+ \S+ \[[^\]]+\] "/;

function sniffSystem(raw: string): "nginx_combined" | "cloudflare_csv" {
  const firstLine = raw.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  if (COMBINED_SNIFF.test(firstLine.trim())) return "nginx_combined";
  return "cloudflare_csv";
}

export async function crawlerIngest(input: z.infer<typeof inputSchema>) {
  const parsed = inputSchema.parse(input);
  if (!parsed.file_path && !parsed.content) {
    throw new Error("Provide either file_path or content");
  }

  const raw = parsed.content ?? (await readFile(parsed.file_path!, "utf8"));
  const sourceFile = parsed.file_path ?? "<inline-log>";

  const system =
    parsed.system === "auto"
      ? sniffSystem(raw)
      : parsed.system === "apache_combined"
        ? "nginx_combined"
        : parsed.system;

  const parseResult =
    system === "nginx_combined" ? parseCombinedLog(raw) : parseCloudflareCsv(raw);

  const warnings = [...parseResult.warnings];
  if (parseResult.hits.length === 0) {
    return {
      system,
      rows_parsed: 0,
      rows_stored: 0,
      rows_skipped_duplicate: 0,
      unclassified_requests: 0,
      bot_summary: [],
      verification: null,
      warnings: warnings.length > 0 ? warnings : ["no parsable rows found"],
    };
  }

  const sourceSystem: CrawlerSourceSystem =
    parsed.system === "apache_combined" ? "apache" : system === "nginx_combined" ? "nginx" : "cloudflare";

  const paths = storePaths(parsed.root);
  const rangesDir = parsed.ranges_dir ?? join(paths.root, "bot-ranges");

  const rangeLoad: RangeLoadResult = parsed.verify_ips
    ? await loadBotRanges(rangesDir)
    : {
        byFamily: new Map<string, LoadedBotRanges>(),
        warnings: ["verify_ips=false — IP verification skipped"],
        filesLoaded: [],
      };
  warnings.push(...rangeLoad.warnings);

  let unclassified = 0;
  const records: CrawlerHitInput[] = parseResult.hits.map((hit: ParsedLogHit) => {
    const verification = verifyBotHit({ ua: hit.ua, ip: hit.ip, ranges: rangeLoad.byFamily });
    if (!verification.token) unclassified += 1;
    return {
      date: hit.date,
      bot: verification.token,
      bot_family: verification.family,
      bot_verified: verification.bot_verified,
      ua: hit.ua,
      ip: hit.ip,
      method: hit.method,
      path: hit.path,
      status: hit.status,
      bytes: hit.bytes,
      requests: 1,
      source_system: sourceSystem,
      source_file: sourceFile,
      dedupe_source: hit.raw,
    };
  });

  const store = await CrawlerStore.open({ root: parsed.root });
  const summary = await store.importRows({ records });

  const botSummary = store.hitsByBot().map((b) => ({
    ...b,
    evidence: "observed" as const,
    note: b.verified_requests > 0 ? "IP-verified log observations" : "user-agent match only (IP unverified)",
  }));

  return {
    system,
    rows_parsed: parseResult.hits.length,
    rows_stored: summary.rows_imported,
    rows_skipped_duplicate: summary.rows_skipped_duplicate,
    unclassified_requests: unclassified,
    bot_summary: botSummary,
    verification: {
      ranges_dir: rangesDir,
      verify_ips: parsed.verify_ips,
      files_loaded: rangeLoad.filesLoaded,
      sources: rangeFilesDocumentation(rangesDir),
      note:
        "bot_verified is true only when the hit IP falls inside a published range file. Missing or empty range files leave hits unverified (user-agent match only) — never assumed true.",
    },
    data_class: "observed" as const,
    method: `${sourceSystem} ${system} ingest (layer L5, log-derived)`,
    caveats: [
      "a bot fetching a page proves retrieval, not inclusion in an answer",
      "UA strings can be spoofed; unverified hits are labelled user-agent match only",
    ],
    warnings,
  };
}

/** Where each family's published ranges live, so users can populate the range files. */
function rangeFilesDocumentation(rangesDir: string): Array<{ family: string; range_file: string; source_url: string | null; status: string }> {
  return BOT_FAMILIES.map((f) => ({
    family: f.family,
    range_file: `${rangesDir}/${f.range_file}`,
    source_url: f.range_source_url,
    status: f.range_status,
  }));
}
