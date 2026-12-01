import type { Platform } from "../types.js";
import { log } from "./log.js";

/**
 * Model-id health check.
 *
 * Model strings retire without warning and a retired id usually still returns
 * an error *inside* a 200 response, so a stale id can look like "no citations".
 * This check logs; it never throws, because a false positive must not stop the
 * server from starting.
 *
 * Only ids verified against a primary source are listed as retired. Anything
 * else is reported as "not in the maintained list", which is a prompt to check
 * rather than a claim that it is dead.
 */

export type RetiredModel = {
  /** ISO date the id stopped being served, per the vendor. */
  retired_on: string;
  /** Primary source for the retirement. */
  source: string;
  /** The documented replacement, where the vendor published one. */
  replaced_by?: string;
};

export const RETIRED_MODEL_IDS: Record<string, RetiredModel> = {
  "gpt-4o-search-preview": {
    retired_on: "2026-07-23",
    source: "https://developers.openai.com/api/docs/guides/tools-web-search",
  },
  "gpt-4o-mini-search-preview": {
    retired_on: "2026-07-23",
    source: "https://developers.openai.com/api/docs/guides/tools-web-search",
  },
  "o4-mini": {
    retired_on: "2026-10-23",
    source: "https://developers.openai.com/api/docs/guides/tools-web-search",
  },
};

/**
 * Ids the code currently ships with. Phase 1 moves this ownership into the
 * adapters themselves; until then this table is the single place to update.
 */
export const ADAPTER_MODELS: Partial<Record<Platform, string>> = {
  openai: "gpt-5-search-api",
  gemini: "gemini-2.5-pro",
  claude: "claude-sonnet-5-5",
  perplexity: "perplexity/sonar",
};

/** Ids observed in current vendor documentation. Not exhaustive, by design. */
export const KNOWN_MODEL_IDS: ReadonlySet<string> = new Set([
  // OpenAI
  "gpt-5-search-api",
  // Anthropic
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-fable-5",
  "claude-mythos-5",
  "claude-sonnet-4-6",
  // Google
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  // Perplexity
  "perplexity/sonar",
]);

export type ModelWarning = {
  platform: Platform;
  model: string;
  reason: "retired" | "unknown";
  message: string;
  source?: string;
};

export function checkModelId(platform: Platform, modelId: string): ModelWarning[] {
  const warnings: ModelWarning[] = [];

  const retired = RETIRED_MODEL_IDS[modelId];
  if (retired) {
    warnings.push({
      platform,
      model: modelId,
      reason: "retired",
      message: `model ${modelId} was retired on ${retired.retired_on}${
        retired.replaced_by ? `; use ${retired.replaced_by}` : ""
      }`,
      source: retired.source,
    });
    return warnings;
  }

  if (!KNOWN_MODEL_IDS.has(modelId)) {
    warnings.push({
      platform,
      model: modelId,
      reason: "unknown",
      message: `model ${modelId} is not in the maintained list; verify it is still served before trusting empty results`,
    });
  }

  return warnings;
}

/** Check every configured adapter model. Returns warnings; never throws. */
export function checkAdapterModels(
  models: Partial<Record<Platform, string>> = ADAPTER_MODELS,
): ModelWarning[] {
  const out: ModelWarning[] = [];
  for (const [platform, modelId] of Object.entries(models)) {
    if (!modelId) continue;
    out.push(...checkModelId(platform as Platform, modelId));
  }
  return out;
}

/** Log model warnings at startup. Silent when everything looks current. */
export function logModelHealth(): ModelWarning[] {
  const warnings = checkAdapterModels();
  for (const warning of warnings) {
    log.warn(`model health: ${warning.message}`, {
      platform: warning.platform,
      source: warning.source,
    });
  }
  return warnings;
}
