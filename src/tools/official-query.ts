import { z } from "zod";
import {
  OFFICIAL_PLATFORM_CAVEATS,
  OfficialStore,
} from "../lib/store/official.js";
import type { MetricEnvelope } from "../types.js";

export const officialQueryInputSchema = {
  platform: z
    .enum(["bing", "google_search"])
    .describe("Official platform to query ('bing' or 'google_search')."),
  property: z.string().optional().describe("Filter by property."),
  metric: z
    .enum(["impressions", "citations", "clicks"])
    .optional()
    .describe("Metric to query."),
  dimension: z
    .enum(["page", "country", "device", "date", "grounding_query", "topic"])
    .optional()
    .describe("Dimension filter."),
  start: z.string().optional().describe("Inclusive ISO date start (YYYY-MM-DD)."),
  end: z.string().optional().describe("Inclusive ISO date end (YYYY-MM-DD)."),
  root: z.string().optional().describe("Optional store root directory override."),
};

const inputSchema = z.object(officialQueryInputSchema);

export async function officialQuery(input: z.infer<typeof inputSchema>) {
  const parsed = inputSchema.parse(input);

  if (parsed.platform === "google_search" && parsed.metric === "citations") {
    throw new Error(
      "google_search Generative AI report exposes impressions only and cannot be queried for citations.",
    );
  }

  const store = await OfficialStore.open({ root: parsed.root });
  const rows = store.query({
    platform: parsed.platform,
    property: parsed.property,
    metric: parsed.metric,
    dimension: parsed.dimension,
    start: parsed.start,
    end: parsed.end,
  });

  const caveats = [...OFFICIAL_PLATFORM_CAVEATS[parsed.platform]];
  const dates = rows.map((r) => r.date).sort();
  const window = {
    start: parsed.start ?? dates[0] ?? "",
    end: parsed.end ?? dates[dates.length - 1] ?? "",
  };

  // Group total by metric+dimension_value
  const envelopes: Array<
    MetricEnvelope<number> & {
      metric: string;
      dimension: string;
      dimension_value: string;
      metric_available: boolean;
    }
  > = rows.map((r) => ({
    value: r.value,
    data_class: "reported",
    platform: r.platform,
    surface: "webmaster_report",
    window: { start: r.date, end: r.date },
    sample_size: 0,
    method: `official CSV import (${r.source_file})`,
    caveats: r.metric_available
      ? caveats
      : [...caveats, `metric '${r.metric}' is not officially supplied by this report`],
    metric: r.metric,
    dimension: r.dimension,
    dimension_value: r.dimension_value,
    metric_available: r.metric_available,
  }));

  return {
    platform: parsed.platform,
    data_class: "reported" as const,
    window,
    count: envelopes.length,
    caveats,
    envelopes,
  };
}
