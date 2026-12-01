import { z } from "zod";
import { EventStore } from "../lib/store/index.js";
import type { Platform } from "../types.js";

export const sourcesSeenInputSchema = {
  run_id: z.string().optional().describe("Specific run_id to inspect."),
  prompt_id: z.string().optional().describe("Filter by prompt_id."),
  platform: z
    .enum(["openai", "claude", "gemini", "perplexity", "google_ai_overview", "google_ai_mode"])
    .optional()
    .describe("Filter by platform."),
  start: z.string().optional().describe("Inclusive ISO date start."),
  end: z.string().optional().describe("Inclusive ISO date end."),
  root: z.string().optional().describe("Optional store root directory override."),
};

const inputSchema = z.object(sourcesSeenInputSchema);

export async function sourcesSeen(input: z.infer<typeof inputSchema>) {
  const parsed = inputSchema.parse(input);
  const store = await EventStore.open({ root: parsed.root });

  if (parsed.run_id) {
    const run = store.getRun(parsed.run_id);
    if (!run) {
      return { runs: [], total_sources: 0 };
    }
    const citedUrls = new Set(run.citations.map((c) => c.url));
    const sources = [...run.sources_seen]
      .sort((a, b) => a.rank - b.rank)
      .map((s) => ({ ...s, cited: citedUrls.has(s.url) }));
    return {
      runs: [
        {
          run_id: run.run_id,
          platform: run.platform,
          started_at: run.started_at,
          sources,
        },
      ],
      total_sources: sources.length,
    };
  }

  const runs = store.listRuns({
    platform: parsed.platform as Platform | undefined,
    promptId: parsed.prompt_id,
    since: parsed.start,
    until: parsed.end,
  });

  let totalSources = 0;
  const formatted = runs.map((run) => {
    const citedUrls = new Set(run.citations.map((c) => c.url));
    const sources = [...run.sources_seen]
      .sort((a, b) => a.rank - b.rank)
      .map((s) => ({ ...s, cited: citedUrls.has(s.url) }));
    totalSources += sources.length;
    return {
      run_id: run.run_id,
      platform: run.platform,
      started_at: run.started_at,
      sources,
    };
  });

  return {
    runs: formatted,
    total_sources: totalSources,
  };
}
