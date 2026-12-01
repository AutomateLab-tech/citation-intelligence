import { z } from "zod";
import { domainOfUrl, registeredDomain } from "../lib/domains.js";
import { EventStore } from "../lib/store/index.js";
import type { RunEvent } from "../lib/store/events.js";
import type { Platform } from "../types.js";

export const retrievalEligibilityInputSchema = {
  domain: z
    .string()
    .optional()
    .describe("Optional domain to filter read/cited URLs (e.g. 'automatelab.tech')."),
  platforms: z
    .array(
      z.enum([
        "openai",
        "claude",
        "gemini",
        "perplexity",
        "google_ai_overview",
        "google_ai_mode",
        "brave_serp",
      ]),
    )
    .optional()
    .describe("Platforms to evaluate. Defaults to all platforms present in the store."),
  panel_id: z.string().optional().describe("Filter runs by panel_id."),
  start: z.string().optional().describe("Inclusive ISO date start."),
  end: z.string().optional().describe("Inclusive ISO date end."),
  root: z.string().optional().describe("Optional store root directory override."),
};

const inputSchema = z.object(retrievalEligibilityInputSchema);

/** Platforms whose API response exposes a consulted-sources (read) set. */
export const READ_SET_PLATFORMS: ReadonlySet<Platform> = new Set([
  "openai",
  "claude",
  "gemini",
]);

export const UNSUPPORTED_READ_SET_REASON: Partial<Record<Platform, string>> = {
  perplexity: "no retrieval set verified in Agent API response",
  google_ai_overview: "SERP capture exposes cited references only, not full retrieval set",
  google_ai_mode: "SERP capture exposes cited references only, not full retrieval set",
  brave_serp: "web_rank engine has no read-vs-cited split",
};

export type PlatformEligibilityResult =
  | {
      platform: Platform;
      supported: true;
      data_class: "observed";
      runs_evaluated: number;
      /** Denominator for every rate in this result: no bare percentages. */
      sample_size: number;
      read_count: number;
      cited_count: number;
      read_not_cited_count: number;
      read_not_cited_rate: number | null;
      caveats: string[];
    }
  | {
      platform: Platform;
      supported: false;
      reason: string;
    };

export function computePlatformEligibility(
  platform: Platform,
  runs: readonly RunEvent[],
  domain?: string,
): PlatformEligibilityResult {
  if (!READ_SET_PLATFORMS.has(platform)) {
    return {
      platform,
      supported: false,
      reason:
        UNSUPPORTED_READ_SET_REASON[platform] ??
        "platform does not expose a retrieval (read) set",
    };
  }

  const cleanRuns = runs.filter((r) => r.platform === platform && r.status === "ok");
  const target = domain ? registeredDomain(domain) : null;

  let readCount = 0;
  let citedCount = 0;
  let readNotCitedCount = 0;

  for (const run of cleanRuns) {
    const readUrls = new Set<string>();
    for (const s of run.sources_seen) {
      const dom = s.domain || domainOfUrl(s.url) || "";
      if (target && registeredDomain(dom) !== target) continue;
      readUrls.add(s.url);
    }

    const citedUrls = new Set<string>();
    for (const c of run.citations) {
      const dom = c.domain || domainOfUrl(c.url) || "";
      if (target && registeredDomain(dom) !== target) continue;
      citedUrls.add(c.url);
    }

    readCount += readUrls.size;
    let runCitedFromRead = 0;
    for (const u of readUrls) {
      if (citedUrls.has(u)) runCitedFromRead++;
    }
    citedCount += runCitedFromRead;
    readNotCitedCount += readUrls.size - runCitedFromRead;
  }

  return {
    platform,
    supported: true,
    data_class: "observed",
    runs_evaluated: cleanRuns.length,
    /** Denominator for every rate in this result: no bare percentages. */
    sample_size: cleanRuns.length,
    read_count: readCount,
    cited_count: citedCount,
    read_not_cited_count: readNotCitedCount,
    read_not_cited_rate: readCount > 0 ? readNotCitedCount / readCount : null,
    caveats:
      cleanRuns.length === 0
        ? ["no clean (status=ok) runs found for this platform"]
        : ["computed per run over clean (status=ok) observations only"],
  };
}

export async function retrievalEligibility(input: z.infer<typeof inputSchema>) {
  const parsed = inputSchema.parse(input);
  const store = await EventStore.open({ root: parsed.root });
  const allRuns = store.dedupedRuns({
    panelId: parsed.panel_id,
    since: parsed.start,
    until: parsed.end,
  });

  const platforms: Platform[] =
    parsed.platforms ??
    (Array.from(new Set(allRuns.map((r) => r.platform))) as Platform[]);

  const results = platforms.map((p) =>
    computePlatformEligibility(p, allRuns, parsed.domain),
  );

  return {
    domain: parsed.domain ?? null,
    results,
  };
}
