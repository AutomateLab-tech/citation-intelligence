import { mkdir, open, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { storePaths } from "./paths.js";
import { monthShard, sha256Hex, uuidv7 } from "./events.js";
import type { ParsedOfficialRow } from "../parsers/bing-ai-performance.js";

export type OfficialPlatform = "bing" | "google_search";
export type OfficialDimension =
  | "page"
  | "country"
  | "device"
  | "date"
  | "grounding_query"
  | "topic";
export type OfficialMetricName = "impressions" | "citations" | "clicks";

export type OfficialMetricRecord = {
  type: "official_metric";
  v: 1;
  id: string;
  platform: OfficialPlatform;
  property: string;
  surface: "webmaster_report";
  date: string;
  metric: OfficialMetricName;
  dimension: OfficialDimension;
  dimension_value: string;
  value: number;
  metric_available: boolean;
  source_file: string;
  imported_at: string;
  dedupe_key: string;
  raw_row?: Record<string, string>;
};

export const OFFICIAL_PLATFORM_CAVEATS: Record<OfficialPlatform, string[]> = {
  google_search: [
    "impressions only; no query or citation dimension available",
    "GSC Generative AI performance report has no API or BigQuery export",
  ],
  bing: [
    "grounding queries are grouped phrases, not verbatim user prompts",
    "sourced from Bing Webmaster Tools AI Performance CSV export",
  ],
};

export function officialDedupeKey(parts: {
  platform: OfficialPlatform;
  property: string;
  surface: "webmaster_report";
  date: string;
  metric: OfficialMetricName;
  dimension: OfficialDimension;
  dimension_value: string;
}): string {
  return sha256Hex(
    [
      parts.platform,
      parts.property,
      parts.surface,
      parts.date,
      parts.metric,
      parts.dimension,
      parts.dimension_value,
    ].join("\0"),
  );
}

export class OfficialStore {
  private readonly dir: string;
  private readonly rows: OfficialMetricRecord[];
  private readonly seenKeys: Set<string>;

  private constructor(dir: string, rows: OfficialMetricRecord[]) {
    this.dir = dir;
    this.rows = rows;
    this.seenKeys = new Set(rows.map((r) => r.dedupe_key));
  }

  static async open(options: { root?: string } = {}): Promise<OfficialStore> {
    const paths = storePaths(options.root);
    const dir = join(paths.root, "official");
    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort();
    } catch {
      files = [];
    }

    const rows: OfficialMetricRecord[] = [];
    for (const file of files) {
      const raw = await readFile(join(dir, file), "utf8");
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as OfficialMetricRecord;
          if (parsed?.type === "official_metric" && parsed.dedupe_key) {
            rows.push(parsed);
          }
        } catch {
          // ignore malformed line
        }
      }
    }

    return new OfficialStore(dir, rows);
  }

  async importRows(params: {
    rows: ParsedOfficialRow[];
    property: string;
    sourceFile: string;
  }): Promise<{
    rows_imported: number;
    rows_skipped_duplicate: number;
    date_range: { start: string | null; end: string | null };
  }> {
    const importedAt = new Date().toISOString();
    const toWrite = new Map<string, OfficialMetricRecord[]>();
    let imported = 0;
    let skipped = 0;
    let minDate: string | null = null;
    let maxDate: string | null = null;

    for (const row of params.rows) {
      // Contract guard: google_search can never emit citations.
      if (row.platform === "google_search" && row.metric === "citations") {
        throw new Error("google_search cannot emit a citations metric");
      }

      const key = officialDedupeKey({
        platform: row.platform,
        property: params.property,
        surface: "webmaster_report",
        date: row.date,
        metric: row.metric,
        dimension: row.dimension,
        dimension_value: row.dimension_value,
      });

      if (!minDate || row.date < minDate) minDate = row.date;
      if (!maxDate || row.date > maxDate) maxDate = row.date;

      if (this.seenKeys.has(key)) {
        skipped++;
        continue;
      }

      this.seenKeys.add(key);
      const record: OfficialMetricRecord = {
        type: "official_metric",
        v: 1,
        id: uuidv7(),
        platform: row.platform,
        property: params.property,
        surface: "webmaster_report",
        date: row.date,
        metric: row.metric,
        dimension: row.dimension,
        dimension_value: row.dimension_value,
        value: row.value,
        metric_available: row.metric_available,
        source_file: params.sourceFile,
        imported_at: importedAt,
        dedupe_key: key,
        raw_row: row.raw_row,
      };
      this.rows.push(record);
      imported++;

      const shard = `${monthShard(row.date)}.jsonl`;
      const bucket = toWrite.get(shard) ?? [];
      bucket.push(record);
      toWrite.set(shard, bucket);
    }

    if (toWrite.size > 0) {
      await mkdir(this.dir, { recursive: true });
      for (const [shard, records] of toWrite.entries()) {
        const handle = await open(join(this.dir, shard), "a");
        try {
          const payload = records.map((r) => JSON.stringify(r)).join("\n") + "\n";
          await handle.write(payload);
          await handle.sync();
        } finally {
          await handle.close();
        }
      }
    }

    return {
      rows_imported: imported,
      rows_skipped_duplicate: skipped,
      date_range: { start: minDate, end: maxDate },
    };
  }

  query(filter: {
    platform?: OfficialPlatform;
    property?: string;
    metric?: OfficialMetricName;
    dimension?: OfficialDimension;
    start?: string;
    end?: string;
  }): OfficialMetricRecord[] {
    return this.rows.filter((r) => {
      if (filter.platform && r.platform !== filter.platform) return false;
      if (filter.property && r.property !== filter.property) return false;
      if (filter.metric && r.metric !== filter.metric) return false;
      if (filter.dimension && r.dimension !== filter.dimension) return false;
      if (filter.start && r.date < filter.start) return false;
      if (filter.end && r.date > filter.end) return false;
      return true;
    });
  }

  hasData(platform?: OfficialPlatform, property?: string): boolean {
    return this.rows.some((r) => {
      if (platform && r.platform !== platform) return false;
      if (property && r.property !== property) return false;
      return true;
    });
  }
}
