import { mkdir, open, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { storePaths } from "./paths.js";
import { monthShard, sha256Hex, uuidv7 } from "./events.js";

/** Where the log lines came from. */
export type CrawlerSourceSystem = "nginx" | "apache" | "cloudflare" | "log_import";

export type CrawlerHitRecord = {
  type: "crawler_hit";
  v: 1;
  id: string;
  /** UTC date (YYYY-MM-DD) of the hit, from the log line or export row. */
  date: string;
  /** Matched UA token, or null when the UA is not a known AI bot. */
  bot: string | null;
  /** Bot family id (openai, google, ...), or null. */
  bot_family: string | null;
  /** True ONLY when the IP was verified against a loaded published range. */
  bot_verified: boolean;
  ua: string;
  ip: string;
  method: string | null;
  path: string;
  status: number | null;
  bytes: number | null;
  /** Hits this record represents. 1 for log lines; N for aggregated exports. */
  requests: number;
  source_system: CrawlerSourceSystem;
  source_file: string;
  imported_at: string;
  dedupe_key: string;
};

export type CrawlerFilter = {
  start?: string;
  end?: string;
  bot?: string | null;
  bot_family?: string;
  verified_only?: boolean;
  /** Match hits whose path equals or starts with this prefix. */
  path_prefix?: string;
};

export type BotSummary = {
  bot: string;
  bot_family: string | null;
  requests: number;
  verified_requests: number;
  ua_only_requests: number;
  distinct_paths: number;
  window: { start: string; end: string } | null;
};

/** What `importRows` accepts: a hit plus the raw line/row it came from (the dedupe basis). */
export type CrawlerHitInput = Omit<
  CrawlerHitRecord,
  "type" | "v" | "id" | "imported_at" | "dedupe_key"
> & {
  dedupe_source: string;
};

const MONTHLY_FILE = /^\d{4}-\d{2}\.jsonl$/;

/**
 * Dedupe on (source system, source file, raw line). Re-importing the same log
 * file is idempotent; the same line appearing in two different files is kept
 * twice because we cannot prove they are the same event.
 */
export function crawlerDedupeKey(
  sourceSystem: CrawlerSourceSystem,
  sourceFile: string,
  raw: string,
): string {
  return sha256Hex([sourceSystem, sourceFile, raw].join("\0"));
}

export class CrawlerStore {
  private readonly dir: string;
  private readonly rows: CrawlerHitRecord[];
  private readonly seenKeys: Set<string>;

  private constructor(dir: string, rows: CrawlerHitRecord[]) {
    this.dir = dir;
    this.rows = rows;
    this.seenKeys = new Set(rows.map((r) => r.dedupe_key));
  }

  static async open(options: { root?: string } = {}): Promise<CrawlerStore> {
    const paths = storePaths(options.root);
    const dir = join(paths.root, "crawler");
    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => MONTHLY_FILE.test(f)).sort();
    } catch {
      files = [];
    }

    const rows: CrawlerHitRecord[] = [];
    for (const file of files) {
      const raw = await readFile(join(dir, file), "utf8");
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as CrawlerHitRecord;
          if (parsed?.type === "crawler_hit" && parsed.dedupe_key) {
            rows.push(parsed);
          }
        } catch {
          // ignore malformed line
        }
      }
    }
    return new CrawlerStore(dir, rows);
  }

  async importRows(params: {
    records: CrawlerHitInput[];
  }): Promise<{ rows_imported: number; rows_skipped_duplicate: number }> {
    const importedAt = new Date().toISOString();
    const toWrite = new Map<string, CrawlerHitRecord[]>();
    let imported = 0;
    let skipped = 0;

    for (const record of params.records) {
      const key = crawlerDedupeKey(record.source_system, record.source_file, record.dedupe_source);
      if (this.seenKeys.has(key)) {
        skipped++;
        continue;
      }
      this.seenKeys.add(key);

      const { dedupe_source, ...rest } = record;
      const full: CrawlerHitRecord = {
        ...rest,
        type: "crawler_hit",
        v: 1,
        id: uuidv7(),
        imported_at: importedAt,
        dedupe_key: key,
      };
      this.rows.push(full);
      imported++;

      const shard = `${monthShard(full.date)}.jsonl`;
      const bucket = toWrite.get(shard) ?? [];
      bucket.push(full);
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

    return { rows_imported: imported, rows_skipped_duplicate: skipped };
  }

  list(filter: CrawlerFilter = {}): CrawlerHitRecord[] {
    return this.rows.filter((r) => {
      if (filter.start && r.date < filter.start) return false;
      if (filter.end && r.date > filter.end) return false;
      if (filter.bot_family && r.bot_family !== filter.bot_family) return false;
      if (filter.bot !== undefined && r.bot !== filter.bot) return false;
      if (filter.verified_only && !r.bot_verified) return false;
      if (filter.path_prefix) {
        const prefix = filter.path_prefix;
        if (r.path !== prefix && !r.path.startsWith(`${prefix}`) && !pathMatches(r.path, prefix)) {
          return false;
        }
      }
      return true;
    });
  }

  /** Per-bot aggregation over a filter, with verified / ua-only split. */
  hitsByBot(filter: CrawlerFilter = {}): BotSummary[] {
    const rows = this.list(filter);
    const byBot = new Map<string, BotSummary & { paths: Set<string> }>();
    for (const r of rows) {
      const key = r.bot ?? "(unclassified)";
      const entry = byBot.get(key) ?? {
        bot: key,
        bot_family: r.bot_family,
        requests: 0,
        verified_requests: 0,
        ua_only_requests: 0,
        distinct_paths: 0,
        window: null,
        paths: new Set<string>(),
      };
      entry.requests += r.requests;
      if (r.bot_verified) entry.verified_requests += r.requests;
      else if (r.bot) entry.ua_only_requests += r.requests;
      entry.paths.add(normalizePath(r.path));
      entry.window = {
        start: !entry.window || r.date < entry.window.start ? r.date : entry.window.start,
        end: !entry.window || r.date > entry.window.end ? r.date : entry.window.end,
      };
      byBot.set(key, entry);
    }

    return [...byBot.values()]
      .map(({ paths, ...summary }) => {
        summary.distinct_paths = paths.size;
        return summary;
      })
      .sort((a, b) => b.requests - a.requests);
  }

  hasData(): boolean {
    return this.rows.length > 0;
  }

  dateRange(): { start: string | null; end: string | null } {
    let start: string | null = null;
    let end: string | null = null;
    for (const r of this.rows) {
      if (!start || r.date < start) start = r.date;
      if (!end || r.date > end) end = r.date;
    }
    return { start, end };
  }
}

/**
 * Path comparison that tolerates query strings and one side carrying a full
 * URL while the other carries a bare path.
 */
function pathMatches(hitPath: string, target: string): boolean {
  const normHit = normalizePath(hitPath);
  const normTarget = normalizePath(target);
  return normHit === normTarget;
}

function normalizePath(p: string): string {
  let path = p.trim();
  if (path.startsWith("http://") || path.startsWith("https://")) {
    try {
      path = new URL(path).pathname + new URL(path).search;
    } catch {
      // fall through
    }
  }
  const q = path.indexOf("?");
  return q === -1 ? path : path.slice(0, q);
}
