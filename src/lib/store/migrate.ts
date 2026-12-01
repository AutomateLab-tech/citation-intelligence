import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { domainOfUrl } from "../domains.js";
import type {
  CaptureMethod,
  CitationRecord,
  MeasurementSurface,
  Platform,
} from "../../types.js";
import { EventStore } from "./index.js";
import { storePaths } from "./paths.js";
import {
  canonicalJson,
  sha256Hex,
  uuidv7,
  type RunEvent,
} from "./events.js";

const MIGRATION_WARNING =
  "migrated from v0.12 storage; the original surface labelling was not independently verified";

const LEGACY_ENGINE: Record<
  string,
  { platform: Platform; surface: MeasurementSurface; capture: CaptureMethod }
> = {
  perplexity: { platform: "perplexity", surface: "api", capture: "api" },
  openai: { platform: "openai", surface: "api", capture: "api" },
  claude: { platform: "claude", surface: "api", capture: "api" },
  gemini: { platform: "gemini", surface: "api", capture: "api" },
  google_ai_mode: { platform: "google_ai_mode", surface: "serp_capture", capture: "serpapi" },
  bing_serp: { platform: "bing", surface: "serp_capture", capture: "serpapi" },
  brave_serp: { platform: "brave_serp", surface: "serp_capture", capture: "serpapi" },
  brave: { platform: "brave_serp", surface: "serp_capture", capture: "serpapi" },
};

const UNKNOWN_ENGINE = {
  platform: "unknown" as Platform,
  surface: "api" as MeasurementSurface,
  capture: "api" as CaptureMethod,
};

export type MigrationReport = {
  cacheRuns: number;
  snapshotRuns: number;
  alreadyPresent: number;
  skippedFiles: number;
  filesRead: string[];
  warnings: string[];
};

type LegacyCitation = {
  url?: string;
  title?: string;
  rank?: number;
  snippet?: string;
};

type LegacyCacheEntry = {
  type?: string;
  engine?: string;
  query?: string;
  fetched_at?: string;
  citations?: LegacyCitation[];
  raw_answer?: string;
  location?: string;
  hl?: string;
  ai_overview_present?: boolean;
  ai_overview_text?: string;
  sources?: LegacyCitation[];
};

type LegacySnapshot = {
  panel?: string;
  domain?: string;
  engine?: string;
  taken_at?: string;
  per_query?: Array<{
    query?: string;
    cited?: boolean;
    rank?: number;
    matching_urls?: string[];
  }>;
};

/**
 * Import v0.12 storage into the event log.
 *
 * Idempotent: run ids are derived from the source reference, so re-running the
 * import is a no-op. Legacy files are read-only from here.
 */
export async function migrateLegacy(
  options: { root?: string } = {},
): Promise<MigrationReport> {
  const store = await EventStore.open({ root: options.root });
  const paths = storePaths(options.root);

  const report: MigrationReport = {
    cacheRuns: 0,
    snapshotRuns: 0,
    alreadyPresent: 0,
    skippedFiles: 0,
    filesRead: [],
    warnings: [],
  };

  await migrateCache(store, paths.legacyCacheFile, report);
  await migrateSnapshots(store, paths.legacySnapshotsDir, report);

  return report;
}

async function migrateCache(
  store: EventStore,
  file: string,
  report: MigrationReport,
): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return; // no cache file, nothing to do
  }

  let parsed: { version?: number; entries?: LegacyCacheEntry[] };
  try {
    parsed = JSON.parse(raw) as { version?: number; entries?: LegacyCacheEntry[] };
  } catch {
    report.skippedFiles += 1;
    report.warnings.push(`cache.json is not valid JSON; skipped (${file})`);
    return;
  }

  if (!Array.isArray(parsed.entries)) {
    report.skippedFiles += 1;
    report.warnings.push("cache.json has no entries array; skipped");
    return;
  }

  report.filesRead.push("cache.json");

  for (const entry of parsed.entries) {
    if (entry.type === "citation_check") {
      if (await importCitationEntry(store, entry, report)) report.cacheRuns += 1;
    } else if (entry.type === "ai_overview") {
      if (await importAiOverviewEntry(store, entry, report)) report.cacheRuns += 1;
    } else {
      report.skippedFiles += 1;
      report.warnings.push(`unrecognised cache entry type: ${String(entry.type)}`);
    }
  }
}

async function importCitationEntry(
  store: EventStore,
  entry: LegacyCacheEntry,
  report: MigrationReport,
): Promise<boolean> {
  const query = (entry.query ?? "").trim();
  const engine = entry.engine ?? "unknown";
  if (!query) {
    report.warnings.push("cache entry without a query skipped");
    return false;
  }

  const mapping = LEGACY_ENGINE[engine] ?? UNKNOWN_ENGINE;
  const runId = `mig_cache_${sha256Hex(`cache:${engine}:${query.toLowerCase()}`).slice(0, 32)}`;

  if (store.hasRun(runId)) {
    report.alreadyPresent += 1;
    return false;
  }

  const event = makeRunEvent({
    runId,
    query,
    promptId: null,
    panelId: null,
    platform: mapping.platform,
    surface: mapping.surface,
    capture: mapping.capture,
    startedAt: entry.fetched_at ?? new Date().toISOString(),
    citations: toCitationRecords(entry.citations ?? []),
    answer: entry.raw_answer ?? null,
    evidence: entry,
    origin: "cache_migration",
    warnings: [MIGRATION_WARNING],
  });

  await store.append(event);
  return true;
}

async function importAiOverviewEntry(
  store: EventStore,
  entry: LegacyCacheEntry,
  report: MigrationReport,
): Promise<boolean> {
  const query = (entry.query ?? "").trim();
  if (!query) {
    report.warnings.push("AI Overview cache entry without a query skipped");
    return false;
  }

  const runId = `mig_aio_${sha256Hex(
    `aio:${query.toLowerCase()}:${entry.location ?? ""}:${entry.hl ?? ""}`,
  ).slice(0, 32)}`;

  if (store.hasRun(runId)) {
    report.alreadyPresent += 1;
    return false;
  }

  const event = makeRunEvent({
    runId,
    query,
    promptId: null,
    panelId: null,
    platform: "google_ai_overview",
    surface: "serp_capture",
    capture: "serpapi",
    startedAt: entry.fetched_at ?? new Date().toISOString(),
    citations: toCitationRecords(entry.sources ?? []),
    answer: entry.ai_overview_text ?? null,
    evidence: entry,
    origin: "cache_migration",
    geo: entry.location ?? null,
    language: entry.hl ?? null,
    warnings: [
      MIGRATION_WARNING,
      entry.ai_overview_present === false
        ? "source data recorded no AI Overview for this query"
        : "AI Overview presence was recorded but not re-verified",
    ],
  });

  await store.append(event);
  return true;
}

async function migrateSnapshots(
  store: EventStore,
  snapshotsDir: string,
  report: MigrationReport,
): Promise<void> {
  let panels: string[];
  try {
    panels = await readdir(snapshotsDir);
  } catch {
    return;
  }

  for (const panel of panels.sort()) {
    let files: string[];
    try {
      files = (await readdir(join(snapshotsDir, panel))).filter((f) => f.endsWith(".json")).sort();
    } catch {
      continue;
    }

    for (const file of files) {
      let snapshot: LegacySnapshot;
      try {
        snapshot = JSON.parse(
          await readFile(join(snapshotsDir, panel, file), "utf8"),
        ) as LegacySnapshot;
      } catch {
        report.skippedFiles += 1;
        report.warnings.push(`unreadable snapshot skipped: ${panel}/${file}`);
        continue;
      }

      const takenAt = snapshot.taken_at ?? new Date().toISOString();
      const engineName = snapshot.engine ?? "unknown";
      const mapping = LEGACY_ENGINE[engineName] ?? UNKNOWN_ENGINE;
      const perQuery = Array.isArray(snapshot.per_query) ? snapshot.per_query : [];

      if (perQuery.length === 0) {
        report.skippedFiles += 1;
        continue;
      }

      for (const row of perQuery) {
        const query = (row.query ?? "").trim();
        if (!query) continue;

        const runId = `mig_snap_${sha256Hex(
          `snap:${panel}:${file}:${query}`,
        ).slice(0, 32)}`;

        if (store.hasRun(runId)) {
          report.alreadyPresent += 1;
          continue;
        }

        const urls = Array.isArray(row.matching_urls) ? row.matching_urls : [];
        const citations: CitationRecord[] = urls.map((url, index) => ({
          url,
          domain: domainOfUrl(url) ?? "",
          position: row.rank && row.rank > 0 ? row.rank : index + 1,
        }));

        await store.append(
          makeRunEvent({
            runId,
            query,
            promptId: null,
            panelId: panel,
            platform: mapping.platform,
            surface: mapping.surface,
            capture: mapping.capture,
            startedAt: takenAt,
            citations,
            answer: null,
            evidence: row,
            origin: "snapshot_migration",
            warnings: [
              MIGRATION_WARNING,
              "snapshot stored matched URLs only; consulted-but-uncited sources were never recorded",
            ],
          }),
        );
        report.snapshotRuns += 1;
      }
    }
  }
}

function toCitationRecords(citations: LegacyCitation[]): CitationRecord[] {
  return citations
    .filter((c): c is LegacyCitation & { url: string } => typeof c.url === "string" && !!c.url)
    .map((c, index) => ({
      url: c.url,
      domain: domainOfUrl(c.url) ?? "",
      title: c.title,
      position: c.rank && c.rank > 0 ? c.rank : index + 1,
    }));
}

function makeRunEvent(input: {
  runId: string;
  query: string;
  promptId: string | null;
  panelId: string | null;
  platform: Platform;
  surface: MeasurementSurface;
  capture: CaptureMethod;
  startedAt: string;
  citations: CitationRecord[];
  answer: string | null;
  evidence: unknown;
  origin: RunEvent["origin"];
  geo?: string | null;
  language?: string | null;
  warnings: string[];
}): RunEvent {
  return {
    type: "run",
    v: 1,
    id: uuidv7(Date.parse(input.startedAt) || Date.now()),
    at: new Date().toISOString(),

    run_id: input.runId,
    panel_id: input.panelId,
    prompt_id: input.promptId,
    query: input.query,

    platform: input.platform,
    surface: input.surface,
    capture_method: input.capture,
    adapter_version: "0.12-migrated",

    model_id: null,
    model_version: null,

    geo: input.geo ?? null,
    language: input.language ?? null,

    started_at: input.startedAt,
    status: "ok",
    stop_reason: null,
    cost_usd: null,

    evidence_hash: sha256Hex(canonicalJson(input.evidence)),

    queries: [],
    sources_seen: [],
    citations: input.citations,

    answer: input.answer,
    answer_hash: input.answer ? sha256Hex(input.answer) : null,

    usage: null,
    warnings: input.warnings,

    origin: input.origin,
  };
}
