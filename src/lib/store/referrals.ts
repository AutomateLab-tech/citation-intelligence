import { mkdir, open, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { storePaths } from "./paths.js";
import { monthShard, sha256Hex, uuidv7 } from "./events.js";
import type { ParsedReferralRow, ReferralSourceClass } from "../parsers/ga4.js";

/** Where the referral rows came from. */
export type ReferralSourceSystem = "ga4" | "matomo" | "csv";

export type ReferralRecord = {
  type: "referral_row";
  v: 1;
  id: string;
  date: string;
  source: string;
  medium: string | null;
  source_class: ReferralSourceClass;
  ai_canonical: string | null;
  landing_page: string | null;
  sessions: number;
  engaged_sessions: number | null;
  conversions: number | null;
  source_system: ReferralSourceSystem;
  source_file: string;
  imported_at: string;
  dedupe_key: string;
  raw_row?: Record<string, string>;
};

export type ReferralFilter = {
  start?: string;
  end?: string;
  source_class?: ReferralSourceClass;
  ai_canonical?: string;
  landing_page?: string;
};

export type ReferralSummary = {
  rows: number;
  sessions: number;
  engaged_sessions: number;
  conversions: number;
  by_class: Record<ReferralSourceClass, { rows: number; sessions: number; conversions: number }>;
  by_ai_source: Array<{ canonical: string; rows: number; sessions: number; conversions: number }>;
};

/**
 * Dedupe on the semantic identity of the row, NOT the file it came from:
 * re-exporting the same GA4 range from a different file must not double-count.
 */
export function referralDedupeKey(row: ParsedReferralRow, sourceSystem: ReferralSourceSystem): string {
  return sha256Hex(
    [
      sourceSystem,
      row.date,
      row.source,
      row.medium ?? "",
      row.landing_page ?? "",
      row.source_class,
      row.ai_canonical ?? "",
    ].join("\0"),
  );
}

const MONTHLY_FILE = /^\d{4}-\d{2}\.jsonl$/;

export class ReferralStore {
  private readonly dir: string;
  private readonly rows: ReferralRecord[];
  private readonly seenKeys: Set<string>;

  private constructor(dir: string, rows: ReferralRecord[]) {
    this.dir = dir;
    this.rows = rows;
    this.seenKeys = new Set(rows.map((r) => r.dedupe_key));
  }

  static async open(options: { root?: string } = {}): Promise<ReferralStore> {
    const paths = storePaths(options.root);
    const dir = join(paths.root, "referrals");
    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => MONTHLY_FILE.test(f)).sort();
    } catch {
      files = [];
    }

    const rows: ReferralRecord[] = [];
    for (const file of files) {
      const raw = await readFile(join(dir, file), "utf8");
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as ReferralRecord;
          if (parsed?.type === "referral_row" && parsed.dedupe_key) {
            rows.push(parsed);
          }
        } catch {
          // ignore malformed line
        }
      }
    }
    return new ReferralStore(dir, rows);
  }

  async importRows(params: {
    rows: ParsedReferralRow[];
    sourceSystem: ReferralSourceSystem;
    sourceFile: string;
  }): Promise<{ rows_imported: number; rows_skipped_duplicate: number; date_range: { start: string | null; end: string | null } }> {
    const importedAt = new Date().toISOString();
    const toWrite = new Map<string, ReferralRecord[]>();
    let imported = 0;
    let skipped = 0;
    let minDate: string | null = null;
    let maxDate: string | null = null;

    for (const row of params.rows) {
      if (!minDate || row.date < minDate) minDate = row.date;
      if (!maxDate || row.date > maxDate) maxDate = row.date;

      const key = referralDedupeKey(row, params.sourceSystem);
      if (this.seenKeys.has(key)) {
        skipped++;
        continue;
      }
      this.seenKeys.add(key);

      const record: ReferralRecord = {
        type: "referral_row",
        v: 1,
        id: uuidv7(),
        date: row.date,
        source: row.source,
        medium: row.medium,
        source_class: row.source_class,
        ai_canonical: row.ai_canonical,
        landing_page: row.landing_page,
        sessions: row.sessions,
        engaged_sessions: row.engaged_sessions,
        conversions: row.conversions,
        source_system: params.sourceSystem,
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

  list(filter: ReferralFilter = {}): ReferralRecord[] {
    return this.rows.filter((r) => {
      if (filter.start && r.date < filter.start) return false;
      if (filter.end && r.date > filter.end) return false;
      if (filter.source_class && r.source_class !== filter.source_class) return false;
      if (filter.ai_canonical && r.ai_canonical !== filter.ai_canonical) return false;
      if (filter.landing_page && r.landing_page !== filter.landing_page) return false;
      return true;
    });
  }

  summarize(filter: ReferralFilter = {}): ReferralSummary {
    const rows = this.list(filter);
    const byClass: Record<ReferralSourceClass, { rows: number; sessions: number; conversions: number }> = {
      ai: { rows: 0, sessions: 0, conversions: 0 },
      unattributed: { rows: 0, sessions: 0, conversions: 0 },
      other: { rows: 0, sessions: 0, conversions: 0 },
    };
    const byAi = new Map<string, { canonical: string; rows: number; sessions: number; conversions: number }>();
    let sessions = 0;
    let engaged = 0;
    let conversions = 0;

    for (const r of rows) {
      sessions += r.sessions;
      engaged += r.engaged_sessions ?? 0;
      conversions += r.conversions ?? 0;

      const cls = byClass[r.source_class]!;
      cls.rows += 1;
      cls.sessions += r.sessions;
      cls.conversions += r.conversions ?? 0;

      if (r.source_class === "ai" && r.ai_canonical) {
        const entry = byAi.get(r.ai_canonical) ?? {
          canonical: r.ai_canonical,
          rows: 0,
          sessions: 0,
          conversions: 0,
        };
        entry.rows += 1;
        entry.sessions += r.sessions;
        entry.conversions += r.conversions ?? 0;
        byAi.set(r.ai_canonical, entry);
      }
    }

    return {
      rows: rows.length,
      sessions,
      engaged_sessions: engaged,
      conversions,
      by_class: byClass,
      by_ai_source: [...byAi.values()].sort((a, b) => b.sessions - a.sessions),
    };
  }

  hasData(): boolean {
    return this.rows.length > 0;
  }
}
