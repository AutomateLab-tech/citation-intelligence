import { fetchJson } from "../fetch.js";
import type { CrawlerHitInput } from "../store/crawler.js";

/**
 * Cloudflare AI-crawl analytics connector (layer L5).
 *
 * Status: the GraphQL schema for AI Crawl Control analytics could NOT be
 * confirmed from a live first-party document (only an archived copy was
 * reachable during the platform research). Per the plan's gating rule, the
 * live path therefore ships OFF behind an explicit opt-in flag, and the CSV
 * import path (`crawler_ingest` with `system=cloudflare_csv`) is the
 * supported route. The normaliser below is written tolerantly so that when
 * the schema is confirmed, only the query constant needs updating.
 */

export const CLOUDFLARE_GRAPHQL_STATUS = "unconfirmed" as const;

export const CLOUDFLARE_GRAPHQL_NOTE =
  "Cloudflare AI Crawl Control GraphQL schema is unconfirmed (archived docs only). Live fetching is disabled unless CITATION_CLOUDFLARE_GRAPHQL=1. Use the CSV export path (crawler_ingest, system=cloudflare_csv) until the schema is verified.";

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";

/** Field aliases for the (unconfirmed) row shape, shared by normaliser and tests. */
const ROW_ALIASES = {
  date: ["date", "datetime", "date_day", "dateRange", "timestamp"],
  bot: ["bot", "botName", "bot_name", "aiBot", "botUserAgent", "userAgent", "ua"],
  requests: ["requests", "count", "sum_requests", "hits"],
  path: ["path", "url", "requestPath", "clientRequestPath"],
} as const;

export type CloudflareCrawlRow = {
  date: string;
  bot: string | null;
  ua: string | null;
  requests: number;
  path: string | null;
};

function pick(row: Record<string, unknown>, aliases: readonly string[]): unknown {
  for (const alias of aliases) {
    if (row[alias] !== undefined && row[alias] !== null && row[alias] !== "") return row[alias];
  }
  return undefined;
}

function toStringValue(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  return null;
}

function toNumberValue(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return null;
}

/** Deep-walk a GraphQL response and normalise every row that looks like a crawl aggregate. */
export function normalizeCloudflareGraphqlResponse(json: unknown): {
  rows: CloudflareCrawlRow[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const found: Record<string, unknown>[] = [];
  collectRows(json, found, 0);

  const rows: CloudflareCrawlRow[] = [];
  for (const row of found) {
    // Cloudflare GraphQL datasets typically nest group-bys under `dimensions`.
    const flat: Record<string, unknown> = {
      ...row,
      ...((row.dimensions && typeof row.dimensions === "object" ? row.dimensions : {}) as Record<string, unknown>),
    };

    const bot = toStringValue(pick(flat, ROW_ALIASES.bot));
    const requests = toNumberValue(pick(flat, ROW_ALIASES.requests));
    if (bot === null && requests === null) continue; // not a crawl row

    const rawDate = toStringValue(pick(flat, ROW_ALIASES.date));
    let date: string | null = null;
    if (rawDate) {
      if (/^\d{10,13}$/.test(rawDate)) {
        const epoch = Number(rawDate);
        date = new Date(rawDate.length === 13 ? epoch : epoch * 1000).toISOString().slice(0, 10);
      } else if (/^\d{4}-\d{2}-\d{2}/.test(rawDate)) {
        date = rawDate.slice(0, 10);
      }
    }
    if (!date) {
      warnings.push(`row without a parsable date skipped: ${JSON.stringify(row).slice(0, 120)}`);
      continue;
    }

    rows.push({
      date,
      bot,
      ua: bot, // the archived schema exposes a bot name, not a full UA string
      requests: requests ?? 0,
      path: toStringValue(pick(flat, ROW_ALIASES.path)),
    });
  }

  return { rows, warnings };
}

function collectRows(node: unknown, out: Record<string, unknown>[], depth: number): void {
  if (depth > 8 || node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        out.push(item as Record<string, unknown>);
      }
      collectRows(item, out, depth + 1);
    }
    return;
  }
  for (const value of Object.values(node as Record<string, unknown>)) {
    collectRows(value, out, depth + 1);
  }
}

/** Turn normalised rows into crawler_hit store inputs (aggregated: requests > 1). */
export function cloudflareRowsToHitInputs(
  rows: CloudflareCrawlRow[],
  zoneId: string,
): CrawlerHitInput[] {
  return rows.map((row) => ({
    date: row.date,
    bot: row.bot,
    bot_family: null, // family is resolved by UA verification at ingest time
    bot_verified: false,
    ua: row.ua ?? "",
    ip: "",
    method: null,
    path: row.path ?? `zone:${zoneId}`,
    status: null,
    bytes: null,
    requests: Math.max(1, Math.round(row.requests)),
    source_system: "cloudflare" as const,
    source_file: `cloudflare-graphql:${zoneId}`,
    dedupe_source: JSON.stringify([zoneId, row.date, row.bot, row.path]),
  }));
}

/**
 * Live GraphQL fetch. Throws unless `CITATION_CLOUDFLARE_GRAPHQL=1` is set —
 * the schema is unconfirmed and shipping it enabled would guess at the shape.
 */
export async function fetchCloudflareAiCrawlAnalytics(params: {
  apiToken: string;
  zoneId: string;
  since: string;
  until?: string;
}): Promise<{ rows: CloudflareCrawlRow[]; warnings: string[] }> {
  if (process.env.CITATION_CLOUDFLARE_GRAPHQL !== "1") {
    throw new Error(CLOUDFLARE_GRAPHQL_NOTE);
  }

  const query = `
    query AiCrawlAnalytics($zoneId: ZoneTag!, $since: Time!, $until: Time!) {
      viewer {
        zones(filter: { zoneTag: $zoneId }) {
          aiCrawlAnalytics(
            limit: 10000,
            filter: { datetime_geq: $since, datetime_leq: $until }
            orderBy: [datetime_DESC]
          ) {
            dimensions { datetime botName requestPath }
            count requests
          }
        }
      }
    }`;

  const res = await fetchJson<{ data?: unknown; errors?: Array<{ message?: string }> }>(GRAPHQL_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${params.apiToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      query,
      variables: { zoneId: params.zoneId, since: params.since, until: params.until ?? new Date().toISOString() },
    }),
    timeoutMs: 30_000,
  });

  if (res.errors?.length) {
    throw new Error(`Cloudflare GraphQL errors: ${res.errors.map((e) => e.message).join("; ")}`);
  }
  return normalizeCloudflareGraphqlResponse(res.data ?? res);
}
