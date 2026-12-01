import { sha256Hex, uuidv7, type RunEvent } from "../../src/lib/store/events.js";

export function sampleRun(overrides: Partial<RunEvent> = {}): RunEvent {
  return {
    type: "run",
    v: 1,
    id: uuidv7(),
    at: new Date().toISOString(),
    run_id: "run-1",
    panel_id: null,
    prompt_id: null,
    query: "best ai seo tool",
    platform: "openai",
    surface: "api",
    capture_method: "api",
    adapter_version: "test",
    model_id: "gpt-6.2-astra",
    model_version: "gpt-6.2-astra-2026-11-01",
    geo: "US",
    language: "en",
    started_at: "2026-11-30T09:00:00.000Z",
    status: "ok",
    stop_reason: null,
    cost_usd: 0.01,
    evidence_hash: sha256Hex("body"),
    queries: [{ seq: 1, query: "ai seo tool", origin: "api_attributed" }],
    sources_seen: [
      { url: "https://example.com/a", domain: "example.com", rank: 1, access: "search_result" },
    ],
    citations: [{ url: "https://example.com/a", domain: "example.com", position: 1 }],
    answer: "Example.",
    answer_hash: sha256Hex("Example."),
    usage: { searches: 1 },
    warnings: [],
    origin: "live",
    ...overrides,
  };
}
