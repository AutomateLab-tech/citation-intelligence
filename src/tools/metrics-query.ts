import { z } from "zod";
import { EventStore, type RunEvent } from "../lib/store/index.js";
import { OfficialStore, OFFICIAL_PLATFORM_CAVEATS } from "../lib/store/official.js";
import { ReferralStore } from "../lib/store/referrals.js";
import { domainOfUrl, registeredDomain } from "../lib/domains.js";
import { describeRate, median, type RateDescription } from "../lib/stats.js";
import type { DataClass, MetricEnvelope, Platform } from "../types.js";
import { READ_SET_PLATFORMS, computePlatformEligibility } from "./retrieval-eligibility.js";

/**
 * The single read API over every data layer (CI-050).
 *
 * Hard rule: metrics from different `data_class` values can never be combined.
 * Requesting a blended metric, or a metric list spanning classes, throws with
 * a message naming both classes and the per-class alternatives. There is no
 * code path in this file that sums `reported` and `observed`.
 */

type MetricSpec = {
  data_class: DataClass;
  description: string;
  requires: Array<"domain" | "term">;
};

export const METRIC_REGISTRY: Record<string, MetricSpec> = {
  citation_rate: { data_class: "observed", description: "responses citing the domain ÷ responses measured", requires: ["domain"] },
  share_of_citations: { data_class: "observed", description: "domain citations ÷ all citations in the same response set, deduped per response", requires: ["domain"] },
  citation_position: { data_class: "observed", description: "median first-citation position of the domain", requires: ["domain"] },
  engine_coverage: { data_class: "observed", description: "platforms citing the domain ≥1 ÷ platforms measured", requires: ["domain"] },
  query_capture_rate: { data_class: "observed", description: "responses whose recorded search queries mention a term ÷ responses with queries", requires: ["term"] },
  retrieval_eligibility: { data_class: "observed", description: "read-but-not-cited rate over clean runs with a read set", requires: ["domain"] },
  ai_referral_sessions: { data_class: "observed", description: "sessions referred by known AI hosts (L4 import)", requires: [] },
  ai_referral_conversion_rate: { data_class: "observed", description: "conversions ÷ sessions on AI-referred traffic", requires: [] },
  ai_impressions: { data_class: "reported", description: "GSC Generative AI report impressions (impressions only; no query or citation dimension)", requires: [] },
  official_citations: { data_class: "reported", description: "Bing AI Performance citation counts (grounding queries are grouped phrases)", requires: [] },
};

/** Blended pseudo-metrics. Refused by name, never computed. */
const REFUSED_METRICS: Record<string, { mixes: [DataClass, DataClass]; alternatives: [string[], string[]] }> = {
  visibility_score: {
    mixes: ["observed", "reported"],
    alternatives: [["citation_rate", "share_of_citations"], ["ai_impressions", "official_citations"]],
  },
  ai_visibility: {
    mixes: ["observed", "reported"],
    alternatives: [["citation_rate", "engine_coverage"], ["ai_impressions"]],
  },
  blended_visibility: {
    mixes: ["observed", "reported"],
    alternatives: [["citation_rate"], ["ai_impressions"]],
  },
};

const METRIC_NAMES = [...Object.keys(METRIC_REGISTRY), ...Object.keys(REFUSED_METRICS)];

export const metricsQueryInputSchema = {
  metric: z
    .string()
    .optional()
    .describe(`Metric name. One of: ${METRIC_NAMES.join(", ")}. Blended names (visibility_score…) are refused.`),
  metrics: z
    .array(z.string())
    .optional()
    .describe("Multiple metrics in one call. All must share a data_class — cross-class combinations are refused."),
  domain: z.string().optional().describe("Domain the metric is computed for (required by citation metrics)."),
  term: z.string().optional().describe("Target term for query_capture_rate."),
  platform: z
    .enum(["openai", "gemini", "google_search", "bing", "perplexity", "claude", "google_ai_overview", "google_ai_mode", "brave_serp"])
    .optional()
    .describe("Restrict to one platform."),
  property: z.string().optional().describe("Verified property for reported (official) metrics."),
  panel_id: z.string().optional().describe("Restrict observed metrics to one panel."),
  start: z.string().optional().describe("Inclusive ISO date start of the window."),
  end: z.string().optional().describe("Inclusive ISO date end of the window."),
  group_by: z
    .enum(["platform", "day", "page", "country", "device", "date", "grounding_query", "topic"])
    .optional()
    .describe(
      "Emit one envelope per group instead of a single aggregate. Observed metrics support 'platform' and 'day'; reported (official) metrics support 'page', 'country', 'device', 'date', 'grounding_query' and 'topic'. Anything else is refused rather than silently ignored.",
    ),
  root: z.string().optional().describe("Optional store root directory override."),
};

const inputSchema = z.object(metricsQueryInputSchema);

class CrossClassRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CrossClassRefusal";
  }
}

function refusalMessage(parts: {
  blended?: string;
  observedNames: string[];
  reportedNames: string[];
}): string {
  const blendNote = parts.blended
    ? `'${parts.blended}' is a blended pseudo-metric that mixes data classes, and numbers from different data classes can never be summed. `
    : `cross-class aggregation refused: these metrics span the 'observed' and 'reported' data classes, which can never be summed. `;
  return (
    blendNote +
    `Query them separately — observed alternatives: ${parts.observedNames.length ? parts.observedNames.join(", ") : "(none in this call)"}; ` +
    `reported alternatives: ${parts.reportedNames.length ? parts.reportedNames.join(", ") : "(none in this call)"}.`
  );
}

function parseMetricList(input: z.infer<typeof inputSchema>): string[] {
  const list: string[] = [];
  if (input.metric) list.push(input.metric);
  if (input.metrics) list.push(...input.metrics);
  if (list.length === 0) {
    throw new Error(`Provide 'metric' or 'metrics'. Available: ${METRIC_NAMES.join(", ")}`);
  }
  for (const name of list) {
    if (!METRIC_REGISTRY[name] && !REFUSED_METRICS[name]) {
      throw new Error(`Unknown metric '${name}'. Available: ${METRIC_NAMES.join(", ")}`);
    }
  }
  return list;
}

/** Validate class consistency and required params. Returns the data_class of the request. */
function validateRequest(names: string[], input: z.infer<typeof inputSchema>): DataClass {
  for (const name of names) {
    const refused = REFUSED_METRICS[name];
    if (refused) {
      throw new CrossClassRefusal(
        refusalMessage({ blended: name, observedNames: refused.alternatives[0]!, reportedNames: refused.alternatives[1]! }),
      );
    }
  }

  const classes = new Set(names.map((n) => METRIC_REGISTRY[n]!.data_class));
  if (classes.size > 1) {
    const observedNames = names.filter((n) => METRIC_REGISTRY[n]!.data_class === "observed");
    const reportedNames = names.filter((n) => METRIC_REGISTRY[n]!.data_class === "reported");
    throw new CrossClassRefusal(refusalMessage({ observedNames, reportedNames }));
  }

  const dataClass = [...classes][0]!;
  for (const name of names) {
    for (const req of METRIC_REGISTRY[name]!.requires) {
      const value = req === "domain" ? input.domain : input.term;
      if (!value) {
        throw new Error(`Metric '${name}' requires '${req}'`);
      }
    }
  }
  return dataClass;
}

// ---------------------------------------------------------------------------
// Observed metric computation (L2 event store + L4 referral store)
// ---------------------------------------------------------------------------

type Envelope = MetricEnvelope<number> & {
  rate?: RateDescription;
  detail?: Record<string, unknown>;
};

function envelope(
  partial: Omit<Envelope, "caveats"> & { caveats?: string[] },
): Envelope {
  return { ...partial, caveats: partial.caveats ?? [] };
}

function domainInRun(run: RunEvent, domain: string): boolean {
  const target = registeredDomain(domain.toLowerCase());
  return run.citations.some((c) => {
    const dom = c.domain || domainOfUrl(c.url) || "";
    return registeredDomain(dom) === target;
  });
}

function computeObserved(
  name: string,
  input: z.infer<typeof inputSchema>,
  runs: RunEvent[],
  referralStore: ReferralStore,
): Envelope {
  const window = { start: input.start ?? runs[0]?.started_at.slice(0, 10) ?? "", end: input.end ?? runs.at(-1)?.started_at.slice(0, 10) ?? "" };
  // Non-negotiable: partial runs never contribute to a rate.
  const clean = runs.filter((r) => r.status === "ok");

  switch (name) {
    case "citation_rate": {
      const cited = clean.filter((r) => domainInRun(r, input.domain!)).length;
      const rate = describeRate(cited, clean.length);
      return envelope({
        value: rate.kind === "rate" ? rate.value : rate.value,
        data_class: "observed",
        platform: input.platform ?? "unknown",
        surface: "api",
        window,
        sample_size: clean.length,
        method: "stored prompt-panel runs (deduped per prompt/platform/model/geo/day), status=ok only",
        caveats: [
          "controlled tests measure your prompt set, not platform-wide volume",
          ...(rate.kind === "rate" && !rate.trend_eligible ? ["sample below n=30 — no trend line; treat as directional only"] : []),
        ],
        rate,
      });
    }

    case "share_of_citations": {
      let domainCitations = 0;
      let allCitations = 0;
      for (const run of clean) {
        // Dedupe per response: five citations of one URL count once.
        const seen = new Set<string>();
        for (const c of run.citations) {
          if (seen.has(c.url)) continue;
          seen.add(c.url);
          allCitations++;
          const dom = c.domain || domainOfUrl(c.url) || "";
          if (registeredDomain(dom) === registeredDomain(input.domain!)) domainCitations++;
        }
      }
      const rate = describeRate(domainCitations, allCitations);
      return envelope({
        value: rate.kind === "rate" ? rate.value : rate.value,
        data_class: "observed",
        platform: input.platform ?? "unknown",
        surface: "api",
        window,
        sample_size: clean.length,
        method: "citations of the domain ÷ all distinct cited URLs per response, over clean runs",
        caveats: allCitations === 0 ? ["no citations recorded in the window"] : [],
        rate,
      });
    }

    case "citation_position": {
      const positions: number[] = [];
      for (const run of clean) {
        if (!domainInRun(run, input.domain!)) continue;
        const first = run.citations
          .filter((c) => registeredDomain(c.domain || domainOfUrl(c.url) || "") === registeredDomain(input.domain!))
          .map((c) => c.position)
          .sort((a, b) => a - b)[0];
        if (first !== undefined) positions.push(first);
      }
      const med = median(positions);
      return envelope({
        value: med ?? 0,
        data_class: "observed",
        platform: input.platform ?? "unknown",
        surface: "api",
        window,
        sample_size: positions.length,
        method: "median first-citation position across citing runs (1-based)",
        caveats: [
          ...(positions.length === 0 ? ["the domain was not cited in the window"] : []),
          "position is the index in the engine's citation list, not a rank in a SERP",
        ],
        detail: { citing_runs: positions.length, first_position_median: med },
      });
    }

    case "engine_coverage": {
      const platformsMeasured = new Set(clean.map((r) => r.platform));
      const platformsCiting = new Set(clean.filter((r) => domainInRun(r, input.domain!)).map((r) => r.platform));
      const rate = describeRate(platformsCiting.size, platformsMeasured.size);
      return envelope({
        value: rate.kind === "rate" ? rate.value : rate.value,
        data_class: "observed",
        platform: "unknown",
        surface: "api",
        window,
        sample_size: platformsMeasured.size,
        method: "platforms citing the domain ≥1 ÷ platforms with clean runs in the window",
        caveats: platformsMeasured.size === 0 ? ["no clean runs in the window"] : [] as string[],
        rate,
        detail: { platforms_measured: [...platformsMeasured], platforms_citing: [...platformsCiting] },
      });
    }

    case "query_capture_rate": {
      const withQueries = clean.filter((r) => r.queries.length > 0);
      const needle = input.term!.toLowerCase();
      const captured = withQueries.filter((r) =>
        r.queries.some((q) => q.query.toLowerCase().includes(needle)),
      );
      const rate = describeRate(captured.length, withQueries.length);
      return envelope({
        value: rate.kind === "rate" ? rate.value : rate.value,
        data_class: "observed",
        platform: input.platform ?? "unknown",
        surface: "api",
        window,
        sample_size: withQueries.length,
        method: "responses whose recorded search queries mention the term ÷ responses with recorded queries",
        caveats: withQueries.length === 0 ? ["no runs with recorded queries in the window"] : [],
        rate,
      });
    }

    case "retrieval_eligibility": {
      const results = (["openai", "claude", "gemini"] as Platform[]).map((p) =>
        computePlatformEligibility(p, clean, input.domain!),
      );
      const supported = results.filter((r) => r.supported) as Extract<
        (typeof results)[number],
        { supported: true }
      >[];
      const readCount = supported.reduce((acc, r) => acc + r.read_count, 0);
      const readNotCited = supported.reduce((acc, r) => acc + r.read_not_cited_count, 0);
      const runsEvaluated = supported.reduce((acc, r) => acc + r.runs_evaluated, 0);
      const rate = readCount > 0 ? describeRate(readNotCited, readCount) : null;
      return envelope({
        value: rate?.kind === "rate" ? rate.value : readCount > 0 ? readNotCited / readCount : 0,
        data_class: "observed",
        platform: "unknown",
        surface: "api",
        window,
        sample_size: runsEvaluated,
        method: "read-but-not-cited ÷ read, over clean runs on platforms exposing a read set (openai, claude, gemini)",
        caveats: [
          "read-not-cited is only computable where the platform exposes consulted sources",
          "perplexity, SERP captures and web_rank engines are excluded — no verified read set",
          ...(readCount === 0 ? ["no read-set observations in the window"] : []),
        ],
        rate: rate ?? undefined,
        detail: { per_platform: results },
      });
    }

    case "ai_referral_sessions": {
      const summary = referralStore.summarize({ start: input.start, end: input.end });
      const ai = summary.by_class.ai!;
      return envelope({
        value: ai.sessions,
        data_class: "observed",
        platform: "unknown",
        surface: "log",
        window: { start: input.start ?? "", end: input.end ?? "" },
        sample_size: ai.rows,
        method: "referral analytics import (L4): sessions whose referrer matched a canonical AI host",
        caveats: [
          "a referral is a session, not a citation",
          "most AI-influenced visits carry no referrer and are not in this number",
        ],
        detail: {
          by_ai_source: summary.by_ai_source,
          unattributed_sessions: summary.by_class.unattributed!.sessions,
          other_sessions: summary.by_class.other!.sessions,
        },
      });
    }

    case "ai_referral_conversion_rate": {
      const summary = referralStore.summarize({ start: input.start, end: input.end });
      const ai = summary.by_class.ai!;
      const rate = ai.sessions > 0 ? describeRate(ai.conversions, ai.sessions) : null;
      return envelope({
        value: rate?.kind === "rate" ? rate.value : 0,
        data_class: "observed",
        platform: "unknown",
        surface: "log",
        window: { start: input.start ?? "", end: input.end ?? "" },
        sample_size: ai.sessions,
        method: "conversions ÷ sessions on AI-referred traffic (L4 import)",
        caveats: [
          ...(ai.sessions === 0 ? ["no AI-referred sessions in the window"] : []),
          "attribution model is the source system's (last non-direct click in GA4)",
        ],
        rate: rate ?? undefined,
        detail: { sessions: ai.sessions, conversions: ai.conversions },
      });
    }

    default:
      throw new Error(`Unknown observed metric '${name}'`);
  }
}

// ---------------------------------------------------------------------------
// Reported metric computation (L1 official store)
// ---------------------------------------------------------------------------

type OfficialRow = ReturnType<OfficialStore["query"]>[number];

function officialRowsFor(
  name: string,
  input: z.infer<typeof inputSchema>,
  official: OfficialStore,
): { platform: "bing" | "google_search"; metric: "impressions" | "citations"; rows: OfficialRow[] } {
  const platform = name === "ai_impressions" ? ("google_search" as const) : ("bing" as const);
  const metric = name === "ai_impressions" ? ("impressions" as const) : ("citations" as const);
  const rows = official.query({
    platform,
    property: input.property,
    metric,
    start: input.start,
    end: input.end,
  });
  return { platform, metric, rows };
}

function buildReportedEnvelope(
  name: string,
  input: z.infer<typeof inputSchema>,
  platform: "bing" | "google_search",
  rows: OfficialRow[],
): Envelope {
  let total = 0;
  for (const row of rows) total += row.value;

  return envelope({
    value: total,
    data_class: "reported",
    platform,
    surface: "webmaster_report",
    window: { start: input.start ?? "", end: input.end ?? "" },
    sample_size: 0,
    method: `${platform} webmaster report CSV import (L1); the platform reported these numbers itself`,
    caveats: [
      ...OFFICIAL_PLATFORM_CAVEATS[platform],
      ...(rows.length === 0 ? ["no imported rows match this filter"] : []),
    ],
    detail: { rows: rows.length },
  });
}

/** One envelope per group value, grouped on the requested official dimension. */
function computeReportedGrouped(
  name: string,
  input: z.infer<typeof inputSchema>,
  official: OfficialStore,
): Array<{ group: string; envelope: Envelope }> {
  const { platform, rows } = officialRowsFor(name, input, official);
  const dimension = input.group_by!;

  const groups = new Map<string, OfficialRow[]>();
  for (const row of rows) {
    // `date` lives on every row; the other dimensions only apply to rows that
    // were actually imported under that dimension.
    if (dimension !== "date" && row.dimension !== dimension) continue;
    const key = dimension === "date" ? row.date : row.dimension_value;
    const bucket = groups.get(key) ?? [];
    bucket.push(row);
    groups.set(key, bucket);
  }

  if (groups.size === 0) {
    return [{ group: "(none)", envelope: buildReportedEnvelope(name, input, platform, []) }];
  }
  return [...groups.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([group, groupRows]) => ({
      group,
      envelope: buildReportedEnvelope(name, input, platform, groupRows),
    }));
}

function computeReported(
  name: string,
  input: z.infer<typeof inputSchema>,
  official: OfficialStore,
): Envelope {
  const { platform, rows } = officialRowsFor(name, input, official);
  return buildReportedEnvelope(name, input, platform, rows);
}

// ---------------------------------------------------------------------------
// Tool entry
// ---------------------------------------------------------------------------

const REPORTED_GROUPS = new Set<string>(["page", "country", "device", "date", "grounding_query", "topic"]);
const OBSERVED_GROUPS = new Set<string>(["platform", "day"]);
const REFERRAL_METRICS = new Set<string>(["ai_referral_sessions", "ai_referral_conversion_rate"]);

export async function metricsQuery(input: z.infer<typeof inputSchema>) {
  const parsed = inputSchema.parse(input);
  const names = parseMetricList(parsed);
  const dataClass = validateRequest(names, parsed);

  if (dataClass === "reported") {
    const official = await OfficialStore.open({ root: parsed.root });
    if (!parsed.group_by) {
      const results = names.map((name) => ({ metric: name, ...computeReported(name, parsed, official) }));
      return { data_class: dataClass, results };
    }
    if (!REPORTED_GROUPS.has(parsed.group_by)) {
      throw new Error(
        `group_by '${parsed.group_by}' is not an official report dimension. Reported metrics can group by: ${[
          ...REPORTED_GROUPS,
        ].join(", ")}.`,
      );
    }
    const results = names.flatMap((name) =>
      computeReportedGrouped(name, parsed, official).map((g) => ({
        metric: name,
        group: g.group,
        ...g.envelope,
      })),
    );
    return { data_class: dataClass, group_by: parsed.group_by, results };
  }

  const [store, referralStore] = await Promise.all([
    EventStore.open({ root: parsed.root }),
    ReferralStore.open({ root: parsed.root }),
  ]);
  const runs = store.dedupedRuns({
    since: parsed.start,
    until: parsed.end,
    platform: parsed.platform,
    panelId: parsed.panel_id,
  });

  if (!parsed.group_by) {
    const results = names.map((name) => ({ metric: name, ...computeObserved(name, parsed, runs, referralStore) }));
    return { data_class: dataClass, results };
  }

  // Observed grouping: only the dimensions that exist on stored runs.
  if (!OBSERVED_GROUPS.has(parsed.group_by)) {
    throw new Error(
      `group_by '${parsed.group_by}' is not an observed dimension. Observed metrics can group by: ${[
        ...OBSERVED_GROUPS,
      ].join(", ")}.`,
    );
  }
  const usesReferrals = names.some((n) => REFERRAL_METRICS.has(n));
  if (parsed.group_by === "platform" && usesReferrals) {
    throw new Error(
      "referral metrics have no platform dimension (GA4 traffic acquisition is not per-engine). Use group_by 'day', or query the run-derived metrics for a platform breakdown.",
    );
  }

  const clean = runs.filter((r) => r.status === "ok");
  const results: Array<Record<string, unknown>> = [];

  if (parsed.group_by === "platform") {
    const groups = new Map<string, RunEvent[]>();
    for (const run of clean) {
      const bucket = groups.get(run.platform) ?? [];
      bucket.push(run);
      groups.set(run.platform, bucket);
    }
    for (const name of names) {
      for (const [platform, platformRuns] of groups) {
        results.push({
          metric: name,
          group: platform,
          ...computeObserved(name, { ...parsed, platform: platform as z.infer<typeof inputSchema>["platform"] }, platformRuns, referralStore),
        });
      }
    }
  } else {
    // Group keys come from the metric's own data: run dates for run-derived
    // metrics, referral row dates for referral metrics. Mixing the two would
    // create empty groups that a rate cannot describe.
    const runDays = [...new Set(clean.map((r) => r.started_at.slice(0, 10)))].sort();
    const referralDays = usesReferrals
      ? [...new Set(referralStore.list({ start: parsed.start, end: parsed.end }).map((r) => r.date))].sort()
      : [];
    for (const name of names) {
      const days = REFERRAL_METRICS.has(name) ? referralDays : runDays;
      for (const day of days) {
        const dayRuns = REFERRAL_METRICS.has(name)
          ? []
          : clean.filter((r) => r.started_at.slice(0, 10) === day);
        results.push({
          metric: name,
          group: day,
          ...computeObserved(name, { ...parsed, start: day, end: day }, dayRuns, referralStore),
        });
      }
    }
  }

  return { data_class: dataClass, group_by: parsed.group_by, results };
}

export { METRIC_NAMES };
