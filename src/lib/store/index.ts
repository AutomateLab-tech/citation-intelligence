import { mkdir, open, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Platform, RunStatus } from "../../types.js";
import { log } from "../log.js";
import { storePaths, type StorePaths } from "./paths.js";
import {
  MAX_EVENT_BYTES,
  monthShard,
  parseEvent,
  serializeEvent,
  type RunEvent,
} from "./events.js";

export type RunFilter = {
  since?: string;
  until?: string;
  platform?: Platform;
  panelId?: string;
  promptId?: string;
  status?: RunStatus;
  /** Only runs that cite at least one URL on this domain. */
  domain?: string;
};

export type StoreStats = {
  runs: number;
  skippedLines: number;
  byPlatform: Record<string, number>;
  earliest: string | null;
  latest: string | null;
  shards: string[];
};

/**
 * Append-only event store. The in-memory array is a cache rebuilt from disk on
 * open; it is never the source of truth.
 */
export class EventStore {
  private readonly paths: StorePaths;
  private readonly runs: RunEvent[];
  private readonly corrupt: number;
  private readonly shards: string[];

  private constructor(
    paths: StorePaths,
    runs: RunEvent[],
    corrupt: number,
    shards: string[],
  ) {
    this.paths = paths;
    this.runs = runs;
    this.corrupt = corrupt;
    this.shards = shards;
  }

  static async open(options: { root?: string } = {}): Promise<EventStore> {
    const paths = storePaths(options.root);
    const shards = await listShards(paths.eventsDir);

    const runs: RunEvent[] = [];
    let corrupt = 0;

    for (const shard of shards) {
      const raw = await readFile(join(paths.eventsDir, shard), "utf8");
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        const event = parseEvent(line);
        if (event) runs.push(event);
        else corrupt += 1;
      }
    }

    if (corrupt > 0) {
      log.warn(`event store: skipped ${corrupt} malformed line(s)`);
    }

    return new EventStore(paths, runs, corrupt, shards);
  }

  get root(): string {
    return this.paths.root;
  }

  /** Append one event. Rejects events that could break atomic appends. */
  async append(event: RunEvent): Promise<void> {
    const line = serializeEvent(event);
    const bytes = Buffer.byteLength(line, "utf8");
    if (bytes > MAX_EVENT_BYTES) {
      throw new Error(
        `event too large: ${bytes} bytes exceeds ${MAX_EVENT_BYTES} (run_id=${event.run_id})`,
      );
    }

    await mkdir(this.paths.eventsDir, { recursive: true });
    // Shard by observation time, not append time, so `events/YYYY-MM.jsonl`
    // always contains the runs that happened in that month even when a
    // backfill writes older data later.
    const shard = `${monthShard(event.started_at)}.jsonl`;
    const file = join(this.paths.eventsDir, shard);

    // Single write + fsync per event: the line is either fully on disk or not
    // there at all, so a crash cannot leave a half-line that poisons history.
    const handle = await open(file, "a");
    try {
      await handle.write(`${line}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }

    this.runs.push(event);
    if (!this.shards.includes(shard)) this.shards.push(shard);
  }

  hasRun(runId: string): boolean {
    return this.runs.some((r) => r.run_id === runId);
  }

  getRun(runId: string): RunEvent | null {
    return this.runs.find((r) => r.run_id === runId) ?? null;
  }

  listRuns(filter: RunFilter = {}): RunEvent[] {
    return this.runs.filter((run) => matches(run, filter));
  }

  /**
   * Every (query, platform, model, geo, day) combination is one observation.
   * Duplicate runs replace rather than add, so re-running a prompt cannot
   * inflate a rate.
   */
  dedupedRuns(filter: RunFilter = {}): RunEvent[] {
    return dedupeRuns(this.listRuns(filter));
  }

  citationsFor(
    domain: string,
    options: { since?: string; until?: string; platform?: Platform; limit?: number } = {},
  ): Array<{
    run_id: string;
    query: string;
    platform: Platform;
    position: number;
    url: string;
    started_at: string;
  }> {
    const needle = domain.replace(/^https?:\/\//, "").replace(/\/+$/, "").toLowerCase();
    const sinceMs = options.since ? Date.parse(options.since) : 0;
    const untilMs = options.until ? Date.parse(options.until) : Number.POSITIVE_INFINITY;
    const out: Array<{
      run_id: string;
      query: string;
      platform: Platform;
      position: number;
      url: string;
      started_at: string;
    }> = [];

    for (const run of this.dedupedRuns()) {
      if (options.platform && run.platform !== options.platform) continue;
      const started = Date.parse(run.started_at);
      if (sinceMs && started < sinceMs) continue;
      if (untilMs !== Number.POSITIVE_INFINITY && started > untilMs) continue;

      for (const citation of run.citations) {
        const hay = citation.domain.toLowerCase();
        if (hay !== needle && !hay.endsWith(`.${needle}`)) continue;
        out.push({
          run_id: run.run_id,
          query: run.query,
          platform: run.platform,
          position: citation.position,
          url: citation.url,
          started_at: run.started_at,
        });
      }
    }

    out.sort((a, b) => b.started_at.localeCompare(a.started_at));
    return typeof options.limit === "number" ? out.slice(0, options.limit) : out;
  }

  stats(): StoreStats {
    const byPlatform: Record<string, number> = {};
    let earliest: string | null = null;
    let latest: string | null = null;

    for (const run of this.runs) {
      byPlatform[run.platform] = (byPlatform[run.platform] ?? 0) + 1;
      if (!earliest || run.started_at < earliest) earliest = run.started_at;
      if (!latest || run.started_at > latest) latest = run.started_at;
    }

    return {
      runs: this.runs.length,
      skippedLines: this.corrupt,
      byPlatform,
      earliest,
      latest,
      shards: [...this.shards].sort(),
    };
  }

  get pathsForTests(): StorePaths {
    return this.paths;
  }
}

export function dedupeRuns(runs: RunEvent[]): RunEvent[] {
  const best = new Map<string, RunEvent>();
  for (const run of runs) {
    const key = dedupeKey(run);
    const current = best.get(key);
    if (!current) {
      best.set(key, run);
      continue;
    }
    // Later start wins; ties break on event id (time-ordered UUIDv7).
    if (
      run.started_at > current.started_at ||
      (run.started_at === current.started_at && run.id > current.id)
    ) {
      best.set(key, run);
    }
  }
  return [...best.values()].sort((a, b) => a.started_at.localeCompare(b.started_at));
}

export function dedupeKey(run: RunEvent): string {
  const day = run.started_at.slice(0, 10);
  const prompt = run.prompt_id ?? run.query.trim().toLowerCase();
  return [
    prompt,
    run.platform,
    run.model_version ?? "",
    run.geo ?? "",
    day,
  ].join("\u0000");
}

function matches(run: RunEvent, filter: RunFilter): boolean {
  if (filter.platform && run.platform !== filter.platform) return false;
  if (filter.panelId && run.panel_id !== filter.panelId) return false;
  if (filter.promptId && run.prompt_id !== filter.promptId) return false;
  if (filter.status && run.status !== filter.status) return false;
  if (filter.since && run.started_at < filter.since) return false;
  if (filter.until && run.started_at > filter.until) return false;
  if (filter.domain) {
    const needle = filter.domain.toLowerCase();
    const hit = run.citations.some(
      (c) => c.domain.toLowerCase() === needle || c.domain.toLowerCase().endsWith(`.${needle}`),
    );
    if (!hit) return false;
  }
  return true;
}

async function listShards(eventsDir: string): Promise<string[]> {
  try {
    const files = await readdir(eventsDir);
    return files.filter((f) => f.endsWith(".jsonl")).sort();
  } catch {
    return [];
  }
}

export { storePaths } from "./paths.js";
export type { StorePaths } from "./paths.js";
export * from "./events.js";
