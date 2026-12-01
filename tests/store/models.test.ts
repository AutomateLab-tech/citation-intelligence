import { describe, expect, it } from "vitest";
import {
  ADAPTER_MODELS,
  RETIRED_MODEL_IDS,
  checkAdapterModels,
  checkModelId,
} from "../../src/lib/models.js";

describe("model health", () => {
  it("flags a verified retired id with its source", () => {
    const [warning] = checkModelId("openai", "gpt-4o-search-preview");
    expect(warning?.reason).toBe("retired");
    expect(warning?.source).toMatch(/^https:\/\//);
    expect(warning?.message).toMatch(/retired on 2026-07-23/);
  });

  it("returns exactly one warning for a retired id, not a second 'unknown'", () => {
    expect(checkModelId("openai", "o4-mini")).toHaveLength(1);
  });

  it("flags unlisted ids as unverified rather than dead", () => {
    const [warning] = checkModelId("openai", "gpt-4.1");
    expect(warning?.reason).toBe("unknown");
    expect(warning?.message).toMatch(/not in the maintained list/);
  });

  it("stays quiet for ids present in current vendor docs", () => {
    expect(checkModelId("claude", "claude-sonnet-5-5")).toEqual([]);
    expect(checkModelId("gemini", "gemini-2.5-pro")).toEqual([]);
  });

  it("every retired entry cites a primary source", () => {
    for (const entry of Object.values(RETIRED_MODEL_IDS)) {
      expect(entry.source).toMatch(/^https:\/\//);
      expect(entry.retired_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("checks the shipped adapter table without throwing", () => {
    const warnings = checkAdapterModels();
    expect(warnings).toEqual([]);
  });

  it("skips empty entries in a sparse config", () => {
    expect(checkAdapterModels({ openai: undefined })).toEqual([]);
    expect(Object.keys(ADAPTER_MODELS).length).toBeGreaterThan(0);
  });
});
