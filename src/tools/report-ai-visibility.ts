import { z } from "zod";
import { EventStore } from "../lib/store/index.js";
import { OfficialStore } from "../lib/store/official.js";
import { ReferralStore } from "../lib/store/referrals.js";
import { CrawlerStore } from "../lib/store/crawler.js";
import { describeRate, type RateDescription } from "../lib/stats.js";
import { computePlatformEligibility, READ_SET_PLATFORMS } from "./retrieval-eligibility.js";
import type { Platform } from "../types.js";

/**
 * `report_ai_visibility` (CI-060).
 *
 * One page that answers "what do we actually know about AI visibility for this
 * domain, and how do we know it". Per D6 this ships four measured layers — L1
 * official reports, L2 retrieval eligibility, L4 referrals, L5 crawler logs —
 * and L3 (consumer UI capture) is reported as not configured rather than
 * estimated.
 *
 * Every number leaves this tool inside a `Figure` that names its data class,
 * its method, and the observation count behind it. There is no blended score
 * and no cross-class total: reported, observed and estimated numbers are never
 * added together.
 */

export const MEASURED_LAYERS = ["L1", "L2", "L4", "L5"] as const;
export type MeasuredLayer = (typeof MEASURED_LAYERS)[number];
export type LayerId = MeasuredLayer | "L3";

export const reportAiVisibilityInputSchema = {
  domain: z
    .string()
    .optional()
    .describe("Domain to report on (e.g. 'automatelab.tech'). Required for the observed layers."),
  property: z
    .string()
    .optional()
    .describe("Verified property for the official layer (e.g. 'sc-domain:automatelab.tech')."),
  panel_id: z.string().optional().describe("Restrict observed runs to one panel."),
  start: z.string().optional().describe("Inclusive ISO date start."),
  end: z.string().optional().describe("Inclusive ISO date end."),
  root: z.string().optional().describe("Optional store root directory override."),
};

const inputSchema = z.object(reportAiVisibilityInputSchema);

export type Figure = {
  id: string;
  layer: LayerId;
  label: string;
  /** Null means "we do not have this number" — never 0. */
  value: number | null;
  unit: "count" | "fraction" | "ratio";
  data_class: "reported" | "observed" | "estimated";
  method: string;
  /** Denominator backing the figure. 0 only when the layer has no observations. */
  sample_size: number;
  interval?: { lower: number; upper: number };
  kind?: RateDescription["kind"] | "no_observations";
  caveats: string[];
};

function rateFigure(params: {
  id: string;
  layer: MeasuredLayer;
  label: string;
  successes: number;
  sampleSize: number;
  method: string;
  caveats?: string[];
}): Figure {
  const base = {
    id: params.id,
    layer: params.layer,
    label: params.label,
    unit: "fraction" as const,
    data_class: "observed" as const,
    method: params.method,
    sample_size: params.sampleSize,
    caveats: params.caveats ?? [],
  };
  if (params.sampleSize === 0) {
    return { ...base, value: null, kind: "no_observations", caveats: [...base.caveats, "no observations in this window"] };
  }
  const described = describeRate(params.successes, params.sampleSize);
  return described.kind === "rate"
    ? { ...base, value: described.value, kind: described.kind, interval: described.interval }
    : { ...base, value: described.value, kind: described.kind };
}

export async function reportAiVisibility(input: z.infer<typeof inputSchema>) {
  const parsed = inputSchema.parse(input);
  const window = { start: parsed.start ?? "", end: parsed.end ?? "" };

  const [events, official, referrals, crawler] = await Promise.all([
    EventStore.open({ root: parsed.root }),
    OfficialStore.open({ root: parsed.root }),
    ReferralStore.open({ root: parsed.root }),
    CrawlerStore.open({ root: parsed.root }),
  ]);

  const runs = events.dedupedRuns({ panelId: parsed.panel_id, since: parsed.start, until: parsed.end });
  const cleanRuns = runs.filter((r) => r.status === "ok");

  const figures: Figure[] = [];
  const layers: Array<{
    id: LayerId;
    label: string;
    status: "measured" | "not configured" | "no data in window";
    data_class: "reported" | "observed" | null;
    figures: string[];
    caveats: string[];
  }> = [];

  // --- L1 official (reported) -------------------------------------------------
  const officialRows = official.query({ property: parsed.property, start: parsed.start, end: parsed.end });
  const l1Figures: string[] = [];
  const impressions = officialRows
    .filter((r) => r.platform === "google_search" && r.metric === "impressions")
    .reduce((acc, r) => acc + r.value, 0);
  const reportedCitations = officialRows
    .filter((r) => r.platform === "bing" && r.metric === "citations")
    .reduce((acc, r) => acc + r.value, 0);

  if (officialRows.length > 0) {
    figures.push({
      id: "l1.ai_impressions",
      layer: "L1",
      label: "AI impressions reported by Google Search Console",
      value: impressions,
      unit: "count",
      data_class: "reported",
      method: "sum of imported GSC Gen AI report rows; Google counted these itself",
      sample_size: officialRows.filter((r) => r.platform === "google_search").length,
      caveats: ["reported impressions are not citations and say nothing about position or answer text"],
    });
    l1Figures.push("l1.ai_impressions");

    figures.push({
      id: "l1.reported_citations",
      layer: "L1",
      label: "Citations reported by Bing AI Performance",
      value: reportedCitations,
      unit: "count",
      data_class: "reported",
      method: "sum of imported Bing AI Performance rows; Bing counted these itself",
      sample_size: officialRows.filter((r) => r.platform === "bing").length,
      caveats: [
        "Bing's citation definition is Bing's, not ours; it is not comparable to observed citation counts",
      ],
    });
    l1Figures.push("l1.reported_citations");
  }

  layers.push({
    id: "L1",
    label: "Official platform reports",
    status: officialRows.length > 0 ? "measured" : "no data in window",
    data_class: "reported",
    figures: l1Figures,
    caveats: officialRows.length === 0 ? ["no official rows match this property and window"] : [],
  });

  // --- L2 retrieval eligibility (observed) ------------------------------------
  const platforms = [...new Set(cleanRuns.map((r) => r.platform))] as Platform[];
  const l2Figures: string[] = [];
  const unsupported: Array<{ platform: Platform; reason: string }> = [];
  for (const platform of platforms) {
    if (!READ_SET_PLATFORMS.has(platform)) {
      const result = computePlatformEligibility(platform, cleanRuns, parsed.domain);
      if (!result.supported) unsupported.push({ platform, reason: result.reason });
      continue;
    }
    const result = computePlatformEligibility(platform, cleanRuns, parsed.domain);
    if (!result.supported) continue;
    const figure = rateFigure({
      id: `l2.${platform}.read_not_cited`,
      layer: "L2",
      label: `${platform}: pages read but not cited`,
      successes: result.read_not_cited_count,
      sampleSize: result.read_count,
      method: "per-run comparison of the response's consulted-sources set against its cited set",
      caveats: [
        "the read set is only exposed by OpenAI, Claude and Gemini responses",
        ...result.caveats,
      ],
    });
    figures.push(figure);
    l2Figures.push(figure.id);
  }

  layers.push({
    id: "L2",
    label: "Retrieval eligibility (read vs cited)",
    status: l2Figures.length > 0 ? "measured" : "no data in window",
    data_class: "observed",
    figures: l2Figures,
    caveats: unsupported.map((u) => `${u.platform}: ${u.reason}`),
  });

  // --- L3 consumer UI capture (deliberately off) ------------------------------
  layers.push({
    id: "L3",
    label: "Consumer UI capture",
    status: "not configured",
    data_class: null,
    figures: [],
    caveats: [
      "not measured: consumer UI capture is the least reliable layer and would invite overclaiming in a headline report",
      "AI Overview / AI Mode SERP captures are available separately via signals_ai_overview",
    ],
  });

  // --- L4 referrals (observed) ------------------------------------------------
  const referralRows = referrals.list({ start: parsed.start, end: parsed.end });
  const l4Figures: string[] = [];
  if (referralRows.length > 0) {
    const sessions = referralRows.reduce((acc, r) => acc + r.sessions, 0);
    const conversions = referralRows.reduce((acc, r) => acc + (r.conversions ?? 0), 0);
    figures.push({
      id: "l4.ai_referral_sessions",
      layer: "L4",
      label: "Sessions referred by AI sources",
      value: sessions,
      unit: "count",
      data_class: "observed",
      method: "sum of imported analytics rows whose source classifies as an AI assistant",
      sample_size: referralRows.length,
      caveats: [
        "analytics classifies by referrer, which misses app traffic and dark referrals",
        "a session is not a citation, a click is not an answer impression",
      ],
    });
    l4Figures.push("l4.ai_referral_sessions");

    if (sessions > 0) {
      const figure = rateFigure({
        id: "l4.ai_referral_conversion_rate",
        layer: "L4",
        label: "Conversion rate on AI-referred sessions",
        successes: conversions,
        sampleSize: sessions,
        method: "conversions divided by AI-referred sessions from the imported analytics export",
      });
      figures.push(figure);
      l4Figures.push(figure.id);
    }
  }

  layers.push({
    id: "L4",
    label: "Referral analytics",
    status: referralRows.length > 0 ? "measured" : "no data in window",
    data_class: "observed",
    figures: l4Figures,
    caveats: referralRows.length === 0 ? ["no referral rows imported for this window"] : [],
  });

  // --- L5 crawler logs (observed) --------------------------------------------
  const bots = crawler.hitsByBot({ start: parsed.start, end: parsed.end });
  const l5Figures: string[] = [];
  if (bots.length > 0) {
    const requests = bots.reduce((acc, b) => acc + b.requests, 0);
    const verified = bots.reduce((acc, b) => acc + b.verified_requests, 0);
    figures.push({
      id: "l5.ai_crawler_requests",
      layer: "L5",
      label: "Requests from known AI crawlers",
      value: requests,
      unit: "count",
      data_class: "observed",
      method: "count of imported access-log lines whose user agent matches a known AI crawler",
      sample_size: bots.length,
      caveats: ["one request is not one page read; logs record fetches, not attention"],
    });
    l5Figures.push("l5.ai_crawler_requests");

    const figure = rateFigure({
      id: "l5.ip_verified_share",
      layer: "L5",
      label: "Crawler requests verified against published IP ranges",
      successes: verified,
      sampleSize: requests,
      method: "reverse-DNS and published-range check on each imported hit",
      caveats: ["user-agent-only matches are spoofable and are counted as unverified"],
    });
    figures.push(figure);
    l5Figures.push(figure.id);
  }

  layers.push({
    id: "L5",
    label: "Crawler access logs",
    status: bots.length > 0 ? "measured" : "no data in window",
    data_class: "observed",
    figures: l5Figures,
    caveats: bots.length === 0 ? ["no crawler hits imported for this window"] : [],
  });

  // --- observed citation rate, the one figure people look for first ----------
  const domain = parsed.domain;
  if (domain && cleanRuns.length > 0) {
    const cited = cleanRuns.filter((run) =>
      run.citations.some((c) => c.domain === domain || c.url.includes(domain)),
    ).length;
    const figure = rateFigure({
      id: "l2.observed_citation_rate",
      layer: "L2",
      label: `Share of clean runs that cited ${domain}`,
      successes: cited,
      sampleSize: cleanRuns.length,
      method: "deduplicated runs over the panel, counting a run as cited when any citation matches the domain",
      caveats: ["per-run presence only; does not weight by citation position or prominence"],
    });
    figures.push(figure);
    const layer = layers.find((l) => l.id === "L2")!;
    layer.figures.unshift(figure.id);
    if (layer.status === "no data in window") layer.status = "measured";
  }

  const measured = layers.filter((l) => l.status === "measured").length;
  const counts = {
    reported: figures.filter((f) => f.data_class === "reported").length,
    observed: figures.filter((f) => f.data_class === "observed").length,
    estimated: figures.filter((f) => f.data_class === "estimated").length,
  };

  return {
    report: "ai_visibility" as const,
    generated_at: new Date().toISOString(),
    window,
    domain: domain ?? null,
    property: parsed.property ?? null,
    layers_measured: measured,
    layers_total: layers.length,
    figure_counts_by_class: counts,
    layers,
    figures,
    what_this_does_not_tell_you: [
      "it does not tell you how many people saw an AI answer: impressions are reported by platforms, not observed by us",
      "it does not merge reported, observed and estimated numbers into a single score — any such score would be invented",
      "it does not cover consumer UI state (L3): personalisation, memory and A/B routing are invisible to API capture",
      "it does not attribute revenue: referral sessions and conversions are analytics self-reports",
      "it does not prove that a crawler read a page: a log line is a fetch, and user agents can be spoofed",
      "it does not measure competitors unless you run a panel that includes them",
    ],
    caveats: [
      "no number in this report is a blended score; each figure names its data class and denominator",
      ...(measured === 0 ? ["no layer has data in this window — the report is structurally complete but empty"] : []),
    ],
    method:
      "four independently measured layers (L1 official imports, L2 read-vs-cited, L4 referrals, L5 crawler logs); L3 is reported as not configured",
  };
}
