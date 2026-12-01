import { readFile } from "node:fs/promises";
import { z } from "zod";
import { JWT } from "google-auth-library";
import { EventStore, type RunEvent } from "../lib/store/index.js";
import { domainOfUrl, registeredDomain } from "../lib/domains.js";
import { envKey } from "../lib/config.js";
import { fetchJson } from "../lib/fetch.js";

/**
 * Generate candidate monitoring prompts for a domain (CI-052).
 *
 * Every candidate carries its `source` — panel_gap (stored runs where the
 * domain was NOT cited), gsc_query (Search Console queries the site already
 * ranks for), or paa (People-Also-Ask questions from a SerpApi capture).
 * A candidate that cannot name its source is not emitted; there is no
 * code path that returns one without it.
 */

export const promptsGenerateInputSchema = {
  seed_domain: z.string().min(1).describe("Domain to generate prompts for, e.g. 'automatelab.tech'."),
  industry: z.string().optional().describe("Industry/topic framing for the PAA seed query (e.g. 'AI automation')."),
  n: z.number().int().min(1).max(100).default(20).describe("Maximum candidates to return."),
  gsc_credentials_path: z
    .string()
    .optional()
    .describe("GCP service-account JSON path. Defaults to GOOGLE_APPLICATION_CREDENTIALS; omit to skip the GSC source."),
  gsc_site_url: z.string().optional().describe("GSC siteUrl override. Defaults to 'sc-domain:<seed_domain>'."),
  gsc_start: z.string().optional().describe("GSC window start (ISO date). Defaults to 90 days ago."),
  gsc_end: z.string().optional().describe("GSC window end (ISO date). Defaults to today."),
  serpapi_seed: z
    .string()
    .optional()
    .describe("Seed query for the People-Also-Ask capture. Defaults to '<industry> tools' or the domain name. Requires SERPAPI_KEY."),
  panel_id: z.string().optional().describe("Restrict the panel-gap source to one panel."),
  root: z.string().optional().describe("Optional store root directory override."),
};

const inputSchema = z.object(promptsGenerateInputSchema);

export type PromptSource = "panel_gap" | "gsc_query" | "paa";

export type PromptCandidate = {
  prompt: string;
  source: PromptSource;
  source_detail: Record<string, unknown>;
};

function domainCitedInRun(run: RunEvent, domain: string): boolean {
  const target = registeredDomain(domain.toLowerCase());
  return run.citations.some((c) => {
    const dom = c.domain || domainOfUrl(c.url) || "";
    return registeredDomain(dom) === target;
  });
}

/** Candidates from the panel's own gaps: queries the domain is already tracked for but NOT cited on. */
export function panelGapCandidates(
  runs: readonly RunEvent[],
  domain: string,
  limit: number,
): PromptCandidate[] {
  const target = registeredDomain(domain.toLowerCase());
  const gaps = new Map<string, { runs: number; platforms: Set<string>; first_seen: string; last_seen: string }>();

  for (const run of runs) {
    if (run.status !== "ok") continue;
    if (domainCitedInRun(run, domain)) continue;
    const prompt = run.query.trim();
    if (!prompt) continue;
    const entry = gaps.get(prompt) ?? {
      runs: 0,
      platforms: new Set<string>(),
      first_seen: run.started_at,
      last_seen: run.started_at,
    };
    entry.runs += 1;
    entry.platforms.add(run.platform);
    if (run.started_at < entry.first_seen) entry.first_seen = run.started_at;
    if (run.started_at > entry.last_seen) entry.last_seen = run.started_at;
    gaps.set(prompt, entry);
  }

  return [...gaps.entries()]
    .sort((a, b) => b[1].runs - a[1].runs)
    .slice(0, limit)
    .map(([prompt, info]) => ({
      prompt,
      source: "panel_gap" as const,
      source_detail: {
        tracked_runs_where_domain_not_cited: info.runs,
        platforms: [...info.platforms],
        first_seen: info.first_seen,
        last_seen: info.last_seen,
        note: `stored runs exist for this prompt but ${target} is not cited in any of them`,
      },
    }));
}

type GscRow = { keys?: string[]; impressions?: number; clicks?: number; position?: number };

async function gscTopQueries(args: {
  credentialsPath: string;
  siteUrl: string;
  startDate: string;
  endDate: string;
  rowLimit: number;
}): Promise<GscRow[]> {
  const raw = await readFile(args.credentialsPath, "utf8");
  const creds = JSON.parse(raw) as { client_email: string; private_key: string };
  const jwt = new JWT({
    email: creds.client_email,
    key: creds.private_key,
    scopes: ["https://www.googleapis.com/auth/webmasters.readonly"],
  });
  const { token } = await jwt.getAccessToken();
  if (!token) throw new Error("failed to acquire GSC access token");

  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(args.siteUrl)}/searchAnalytics/query`;
  const res = await fetchJson<{ rows?: GscRow[] }>(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      startDate: args.startDate,
      endDate: args.endDate,
      dimensions: ["query"],
      rowLimit: args.rowLimit,
    }),
    timeoutMs: 20_000,
  });
  return res.rows ?? [];
}

type SerpapiGoogleResponse = {
  related_questions?: Array<{ question?: string }>;
};

async function paaCandidates(
  seed: string,
  apiKey: string,
  limit: number,
): Promise<PromptCandidate[]> {
  const res = await fetchJson<SerpapiGoogleResponse>(
    `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(seed)}&api_key=${encodeURIComponent(apiKey)}`,
    { timeoutMs: 20_000 },
  );
  const questions = (res.related_questions ?? [])
    .map((q) => q.question?.trim())
    .filter((q): q is string => Boolean(q));
  return questions.slice(0, limit).map((question) => ({
    prompt: question,
    source: "paa" as const,
    source_detail: {
      seed_query: seed,
      surface: "Google People Also Ask, captured via SerpApi",
      note: "PAA questions are real user phrasings; an AI Overview for the same query is not guaranteed",
    },
  }));
}

export async function promptsGenerate(input: z.infer<typeof inputSchema>) {
  const parsed = inputSchema.parse(input);

  const store = await EventStore.open({ root: parsed.root });
  const runs = store.dedupedRuns({ panelId: parsed.panel_id });

  const candidates: PromptCandidate[] = panelGapCandidates(runs, parsed.seed_domain, parsed.n);
  const notes: string[] = [];

  // --- GSC source (optional; skipped with a note when not configured) ---
  const gscCreds =
    parsed.gsc_credentials_path ?? envKey("GOOGLE_APPLICATION_CREDENTIALS") ?? undefined;
  if (gscCreds) {
    try {
      const end = parsed.gsc_end ?? new Date().toISOString().slice(0, 10);
      const start =
        parsed.gsc_start ?? new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
      const siteUrl = parsed.gsc_site_url ?? `sc-domain:${parsed.seed_domain}`;
      const rows = await gscTopQueries({
        credentialsPath: gscCreds,
        siteUrl,
        startDate: start,
        endDate: end,
        rowLimit: parsed.n * 2,
      });
      const gscCandidates: PromptCandidate[] = rows
        .filter((r) => r.keys?.[0]?.trim())
        .slice(0, parsed.n)
        .map((r) => ({
          prompt: r.keys![0]!.trim(),
          source: "gsc_query" as const,
          source_detail: {
            impressions: r.impressions ?? 0,
            clicks: r.clicks ?? 0,
            avg_position: r.position ?? null,
            site_url: siteUrl,
            note: "query the site already gets Google impressions for — a citable-demand signal",
          },
        }));
      candidates.push(...gscCandidates);
      notes.push(`gsc_query: ${gscCandidates.length} candidates from Search Console (${start}..${end})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      notes.push(`gsc_query source failed and was skipped: ${msg}`);
    }
  } else {
    notes.push("gsc_query source skipped: no service-account credentials (GOOGLE_APPLICATION_CREDENTIALS or gsc_credentials_path)");
  }

  // --- PAA source (optional; requires SERPAPI_KEY) ---
  const serpapiKey = envKey("SERPAPI_KEY");
  if (serpapiKey) {
    const seed =
      parsed.serpapi_seed ??
      (parsed.industry ? `${parsed.industry} tools` : `best ${parsed.seed_domain} alternatives`);
    try {
      const paa = await paaCandidates(seed, serpapiKey, parsed.n);
      candidates.push(...paa);
      notes.push(`paa: ${paa.length} candidates from People-Also-Ask for seed '${seed}'`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      notes.push(`paa source failed and was skipped: ${msg}`);
    }
  } else {
    notes.push("paa source skipped: SERPAPI_KEY not set");
  }

  // Dedupe on the prompt text, first occurrence wins (panel_gap is strongest evidence).
  const seen = new Set<string>();
  const unique = candidates.filter((c) => {
    const key = c.prompt.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const bySource: Record<string, number> = {};
  for (const c of unique) {
    bySource[c.source] = (bySource[c.source] ?? 0) + 1;
  }

  return {
    seed_domain: parsed.seed_domain,
    candidates: unique.slice(0, parsed.n),
    candidate_count: Math.min(unique.length, parsed.n),
    by_source: bySource,
    notes,
    guarantee: "every candidate carries a source field; candidates without an attributable source are never emitted",
  };
}
