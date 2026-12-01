import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EventStore } from "./index.js";
import { storePaths } from "./paths.js";

/**
 * Monthly roll-up. This is a *derived* view: it never replaces source events
 * and can be regenerated at any time. See ADR-001.
 */
export type MonthAggregate = {
  v: 1;
  month: string;
  generated_at: string;
  runs: number;
  by_platform: Record<string, number>;
  by_status: Record<string, number>;
  by_capture_method: Record<string, number>;
  citations_by_domain: Record<string, number>;
  citations_by_url: Record<string, number>;
  prompts: number;
};

export async function compactMonth(
  store: EventStore,
  month: string,
): Promise<{ path: string; aggregate: MonthAggregate }> {
  const aggregate = aggregateMonth(store, month);
  const paths = storePaths(store.root);
  await mkdir(paths.aggregatesDir, { recursive: true });
  const path = join(paths.aggregatesDir, `${month}.json`);
  await writeFile(path, `${JSON.stringify(aggregate, null, 2)}\n`, "utf8");
  return { path, aggregate };
}

export async function compactAll(
  store: EventStore,
): Promise<Array<{ path: string; aggregate: MonthAggregate }>> {
  const months = new Set(
    store.listRuns().map((r) => r.started_at.slice(0, 7)).filter((m) => m.length === 7),
  );
  const out: Array<{ path: string; aggregate: MonthAggregate }> = [];
  for (const month of [...months].sort()) {
    out.push(await compactMonth(store, month));
  }
  return out;
}

export function aggregateMonth(store: EventStore, month: string): MonthAggregate {
  const runs = store.dedupedRuns({ since: `${month}-01`, until: `${month}-31T23:59:59.999Z` });

  const byPlatform: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  const byCapture: Record<string, number> = {};
  const byDomain: Record<string, number> = {};
  const byUrl: Record<string, number> = {};
  const prompts = new Set<string>();

  for (const run of runs) {
    byPlatform[run.platform] = (byPlatform[run.platform] ?? 0) + 1;
    byStatus[run.status] = (byStatus[run.status] ?? 0) + 1;
    byCapture[run.capture_method] = (byCapture[run.capture_method] ?? 0) + 1;
    prompts.add(run.prompt_id ?? run.query.trim().toLowerCase());

    for (const citation of run.citations) {
      byDomain[citation.domain] = (byDomain[citation.domain] ?? 0) + 1;
      byUrl[citation.url] = (byUrl[citation.url] ?? 0) + 1;
    }
  }

  return {
    v: 1,
    month,
    generated_at: new Date().toISOString(),
    runs: runs.length,
    by_platform: byPlatform,
    by_status: byStatus,
    by_capture_method: byCapture,
    citations_by_domain: byDomain,
    citations_by_url: byUrl,
    prompts: prompts.size,
  };
}
