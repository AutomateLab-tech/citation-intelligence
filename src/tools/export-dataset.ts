import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { EventStore } from "../lib/store/index.js";
import { OfficialStore } from "../lib/store/official.js";
import { ReferralStore } from "../lib/store/referrals.js";
import { CrawlerStore } from "../lib/store/crawler.js";
import { storePaths } from "../lib/store/paths.js";

/**
 * `export_dataset` (CI-061): dump the stored measurements as JSONL or CSV.
 *
 * The `runs` table is exported as the event log's own line format, so the
 * JSONL file can be appended straight back into a fresh store and replayed.
 * Every other table is a flattened projection of the same data.
 */

export const EXPORT_TABLES = [
  "runs",
  "queries",
  "sources_seen",
  "citations",
  "official_metrics",
  "referrals",
  "crawler_hits",
] as const;

export type ExportTable = (typeof EXPORT_TABLES)[number];

export const CORE_TABLES: ExportTable[] = [
  "runs",
  "queries",
  "sources_seen",
  "citations",
  "official_metrics",
  "referrals",
];

export const exportDatasetInputSchema = {
  tables: z
    .array(z.enum(EXPORT_TABLES))
    .min(1)
    .optional()
    .describe(`Tables to export. Defaults to the six core tables: ${CORE_TABLES.join(", ")}.`),
  format: z
    .enum(["jsonl", "csv"])
    .default("jsonl")
    .describe("jsonl keeps provenance intact; csv flattens nested values into JSON strings."),
  start: z.string().optional().describe("Inclusive ISO date start of the export window."),
  end: z.string().optional().describe("Inclusive ISO date end of the export window."),
  dest_dir: z
    .string()
    .optional()
    .describe("Directory to write into. Defaults to <store root>/exports/<timestamp>/."),
  root: z.string().optional().describe("Optional store root directory override."),
};

const inputSchema = z.object(exportDatasetInputSchema);

type Row = Record<string, unknown>;

function collect(table: ExportTable, stores: {
  events: EventStore;
  official: OfficialStore;
  referrals: ReferralStore;
  crawler: CrawlerStore;
  start?: string;
  end?: string;
}): Row[] {
  const runs = stores.events.listRuns({ since: stores.start, until: stores.end });

  switch (table) {
    case "runs":
      // Full event objects: a JSONL export appends straight back into a fresh
      // store and replays identically. CSV flattens nested values itself.
      return runs as unknown as Row[];
    case "queries":
      return runs.flatMap((run) =>
        run.queries.map((q) => ({
          run_id: run.run_id,
          platform: run.platform,
          prompt: run.query,
          started_at: run.started_at,
          seq: q.seq,
          query: q.query,
          origin: q.origin,
        })),
      );
    case "sources_seen":
      return runs.flatMap((run) =>
        run.sources_seen.map((s) => ({
          run_id: run.run_id,
          platform: run.platform,
          started_at: run.started_at,
          url: s.url,
          domain: s.domain,
          rank: s.rank,
          access: s.access,
        })),
      );
    case "citations":
      return runs.flatMap((run) =>
        run.citations.map((c) => ({
          run_id: run.run_id,
          platform: run.platform,
          started_at: run.started_at,
          url: c.url,
          domain: c.domain,
          title: c.title ?? "",
          position: c.position,
          span_start: c.span_start ?? "",
          span_end: c.span_end ?? "",
          page_age: c.page_age ?? "",
        })),
      );
    case "official_metrics":
      return stores.official.query({ start: stores.start, end: stores.end }) as unknown as Row[];
    case "referrals":
      return stores.referrals.list({ start: stores.start, end: stores.end }) as unknown as Row[];
    case "crawler_hits":
      return stores.crawler.list({ start: stores.start, end: stores.end }) as unknown as Row[];
    default: {
      const exhaustive: never = table;
      throw new Error(`unknown export table: ${String(exhaustive)}`);
    }
  }
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(rows: readonly Row[]): string {
  if (rows.length === 0) return "";
  const headers: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        headers.push(key);
      }
    }
  }
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => csvCell(row[h])).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export async function exportDataset(input: z.infer<typeof inputSchema>) {
  const parsed = inputSchema.parse(input);
  const tables = parsed.tables ?? CORE_TABLES;

  const [events, official, referrals, crawler] = await Promise.all([
    EventStore.open({ root: parsed.root }),
    OfficialStore.open({ root: parsed.root }),
    ReferralStore.open({ root: parsed.root }),
    CrawlerStore.open({ root: parsed.root }),
  ]);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const exportDir = parsed.dest_dir ?? join(storePaths(parsed.root).root, "exports", stamp);
  await mkdir(exportDir, { recursive: true });

  const written: Array<{ table: ExportTable; path: string; rows: number }> = [];
  for (const table of tables) {
    const rows = collect(table, {
      events,
      official,
      referrals,
      crawler,
      start: parsed.start,
      end: parsed.end,
    });
    const path = join(exportDir, `${table}.${parsed.format}`);
    const body =
      parsed.format === "jsonl"
        ? rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "")
        : toCsv(rows);
    await writeFile(path, body, "utf8");
    written.push({ table, path, rows: rows.length });
  }

  return {
    export_dir: exportDir,
    format: parsed.format,
    window: { start: parsed.start ?? "", end: parsed.end ?? "" },
    tables: written,
    total_rows: written.reduce((acc, t) => acc + t.rows, 0),
    caveats: [
      "exports contain only data already stored locally; nothing is uploaded",
      "the `runs` table is exported in the event-log line format and can be appended to a fresh store for replay",
      "csv flattens nested objects into JSON strings — use jsonl when provenance matters",
    ],
  };
}
