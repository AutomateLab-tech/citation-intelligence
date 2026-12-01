import { z } from "zod";

/**
 * The engines this server can actually run.
 *
 * `bing_serp` was removed in v0.13.0: the Bing Web Search API was retired on
 * 2025-08-11 and the adapter had been throwing since. `brave` was a duplicate
 * alias of `brave_serp`. Both are gone so that "engine" means one thing.
 */
export const ENGINE_VALUES = [
  "perplexity",
  "claude",
  "openai",
  "gemini",
  "google_ai_mode",
  "brave_serp",
] as const;

export type EngineName = (typeof ENGINE_VALUES)[number];

/** Engines that produce a synthesized answer with citations. */
export const ANSWER_ENGINE_VALUES = [
  "perplexity",
  "claude",
  "openai",
  "gemini",
  "google_ai_mode",
] as const;

export type AnswerEngineName = (typeof ANSWER_ENGINE_VALUES)[number];

export const engineSchema = z.enum([...ENGINE_VALUES, "auto"] as [
  EngineName | "auto",
  ...Array<EngineName | "auto">,
]);

export const answerEngineSchema = z.enum(ANSWER_ENGINE_VALUES);

export function isAnswerEngine(engine: string): engine is AnswerEngineName {
  return (ANSWER_ENGINE_VALUES as readonly string[]).includes(engine);
}
