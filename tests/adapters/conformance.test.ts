import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeCitationRate, isCleanObservation, readNotCited } from "../../src/adapters/contract.js";
import { parseOpenAiResponse, type OpenAiResponsesResult } from "../../src/adapters/openai.js";
import {
  parseGeminiInteractionsResponse,
  parseGeminiLegacyResponse,
  type GeminiInteractionResponse,
  type GeminiLegacyResponse,
} from "../../src/adapters/gemini.js";
import {
  claudeRun,
  parseAnthropicResponse,
  type AnthropicMsgResponse,
} from "../../src/adapters/anthropic.js";
import {
  parsePerplexityAgentResponse,
  type PerplexityAgentResponse,
} from "../../src/adapters/perplexity.js";
import { serpapiAiOverviewRun, type SerpApiGoogleResponse } from "../../src/adapters/serpapi.js";
import {
  parseGoogleAiModeResponse,
  type GoogleAiModeResponse,
} from "../../src/adapters/google-ai-mode.js";

const ADAPTER_DIR = join(process.cwd(), "src", "adapters");

describe("CI-018 Adapter conformance suite (offline)", () => {
  describe("OpenAI Responses API", () => {
    it("captures 3 queries, 9 sources_seen, 4 citations with spans and echoed model", () => {
      const fixture: OpenAiResponsesResult = {
        id: "resp_1",
        model: "gpt-5-search-api-2026-10-01",
        status: "completed",
        usage: { input_tokens: 120, output_tokens: 340 },
        output: [
          {
            type: "web_search_call",
            action: {
              type: "search",
              queries: ["mcp citation tracking", "ai visibility tools", "geo benchmarks"],
              sources: [
                { url: "https://automatelab.tech/blog/mcp-guide/" },
                { url: "https://docs.peec.ai/intro" },
                { url: "https://otterly.ai/pricing" },
                { url: "https://scrunch.com/pricing" },
                { url: "https://example.com/a" },
                { url: "https://example.com/b" },
                { url: "https://example.com/c" },
                { url: "https://example.com/d" },
                { url: "https://example.com/e" },
              ],
            },
          },
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: "AutomateLab and Peec AI both track citations.",
                annotations: [
                  {
                    type: "url_citation",
                    url: "https://automatelab.tech/blog/mcp-guide/",
                    title: "MCP Guide",
                    start_index: 0,
                    end_index: 11,
                  },
                  {
                    type: "url_citation",
                    url: "https://docs.peec.ai/intro",
                    title: "Peec Docs",
                    start_index: 16,
                    end_index: 23,
                  },
                  {
                    type: "url_citation",
                    url: "https://otterly.ai/pricing",
                    title: "Otterly",
                    start_index: 24,
                    end_index: 30,
                  },
                  {
                    type: "url_citation",
                    url: "https://scrunch.com/pricing",
                    title: "Scrunch",
                    start_index: 31,
                    end_index: 40,
                  },
                ],
              },
            ],
          },
        ],
      };

      const run = parseOpenAiResponse(fixture, { modelId: "gpt-5-search-api", geo: "US" });
      expect(run.status).toBe("ok");
      expect(run.model_version).toBe("gpt-5-search-api-2026-10-01");
      expect(run.queries).toHaveLength(3);
      expect(run.sources_seen).toHaveLength(9);
      expect(run.citations).toHaveLength(4);
      expect(run.citations[0]!.span_start).toBe(0);
      expect(run.citations[0]!.span_end).toBe(11);
      expect(readNotCited(run)).toHaveLength(5);
    });

    it("marks incomplete OpenAI responses as partial", () => {
      const run = parseOpenAiResponse(
        { status: "incomplete", output: [] },
        { modelId: "gpt-5-search-api" },
      );
      expect(run.status).toBe("partial");
      expect(run.warnings.length).toBeGreaterThan(0);
    });
  });

  describe("Gemini Interactions & Legacy API", () => {
    it("parses Interactions API steps[] with queries, sources, and citations", async () => {
      const fixture: GeminiInteractionResponse = {
        model: "gemini-2.5-pro-002",
        status: "completed",
        steps: [
          { type: "google_search_call", arguments: { queries: ["n8n mcp server"] } },
          {
            type: "google_search_result",
            results: [
              { url: "https://automatelab.tech/products/mcp/n8n-mcp/" },
              { url: "https://n8n.io/integrations" },
            ],
          },
          {
            type: "model_output",
            content: [
              {
                type: "text",
                text: "AutomateLab ships n8n-mcp.",
                annotations: [
                  {
                    type: "url_citation",
                    url: "https://automatelab.tech/products/mcp/n8n-mcp/",
                    title: "n8n MCP",
                    start_index: 0,
                    end_index: 25,
                  },
                ],
              },
            ],
          },
        ],
      };

      const run = await parseGeminiInteractionsResponse(fixture, { modelId: "gemini-2.5-pro" });
      expect(run.status).toBe("ok");
      expect(run.model_version).toBe("gemini-2.5-pro-002");
      expect(run.queries.map((q) => q.query)).toEqual(["n8n mcp server"]);
      expect(run.sources_seen).toHaveLength(2);
      expect(run.citations).toHaveLength(1);
      expect(readNotCited(run).map((s) => s.domain)).toEqual(["n8n.io"]);
    });

    it("resolves vertexaisearch grounding redirects and separates read vs cited in legacy mode", async () => {
      const fixture: GeminiLegacyResponse = {
        modelVersion: "gemini-2.5-pro",
        candidates: [
          {
            content: { parts: [{ text: "Answer text." }] },
            groundingMetadata: {
              webSearchQueries: ["ai seo mcp"],
              groundingChunks: [
                {
                  web: {
                    uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc",
                    title: "AutomateLab",
                  },
                },
                {
                  web: {
                    uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/def",
                    title: "Uncited Read",
                  },
                },
              ],
              groundingSupports: [
                {
                  segment: { startIndex: 0, endIndex: 12, text: "Answer text." },
                  groundingChunkIndices: [0],
                },
              ],
            },
          },
        ],
      };

      const resolver = async (u: string) =>
        u.endsWith("/abc")
          ? "https://automatelab.tech/products/mcp/ai-seo/"
          : "https://example.org/uncited";

      const run = await parseGeminiLegacyResponse(fixture, {
        modelId: "gemini-2.5-pro",
        resolveRedirect: resolver,
      });

      expect(run.sources_seen.map((s) => s.domain)).toEqual(["automatelab.tech", "example.org"]);
      expect(run.citations.map((c) => c.domain)).toEqual(["automatelab.tech"]);
      expect(readNotCited(run).map((s) => s.domain)).toEqual(["example.org"]);
    });
  });

  describe("Anthropic Messages API", () => {
    it("separates read set from cited set, captures page_age and billing", () => {
      const fixture: AnthropicMsgResponse = {
        model: "claude-sonnet-5-5-20261001",
        stop_reason: "end_turn",
        usage: {
          input_tokens: 100,
          output_tokens: 200,
          server_tool_use: { web_search_requests: 2 },
        },
        content: [
          { type: "server_tool_use", name: "web_search", input: { query: "citation intelligence mcp" } },
          {
            type: "web_search_tool_result",
            content: [
              { url: "https://automatelab.tech/products/mcp/citation-intelligence/", title: "AL", page_age: "2026-11-01" },
              { url: "https://example.com/read-only", title: "Read Only", page_age: "2026-10-15" },
            ],
          },
          {
            type: "text",
            text: "Citation Intelligence tracks AI citations.",
            citations: [
              {
                type: "web_search_result_location",
                url: "https://automatelab.tech/products/mcp/citation-intelligence/",
                title: "AL",
                cited_text: "tracks AI citations",
              },
            ],
          },
        ],
      };

      const run = parseAnthropicResponse(fixture, { modelId: "claude-sonnet-5-5" });
      expect(run.status).toBe("ok");
      expect(run.queries).toHaveLength(1);
      expect(run.sources_seen).toHaveLength(2);
      expect(run.citations).toHaveLength(1);
      expect(run.citations[0]!.page_age).toBe("2026-11-01");
      expect(run.citations[0]!.cited_text).toBe("tracks AI citations");
      expect(run.usage?.cost_usd).toBe(0.02);
    });

    it("maps HTTP 200 web_search_tool_result_error to status=partial", () => {
      const fixture: AnthropicMsgResponse = {
        model: "claude-sonnet-5-5",
        stop_reason: "end_turn",
        content: [
          {
            type: "web_search_tool_result",
            content: { type: "web_search_tool_result_error", error_code: "max_uses_exceeded" },
          },
          { type: "text", text: "Partial answer." },
        ],
      };

      const run = parseAnthropicResponse(fixture, { modelId: "claude-sonnet-5-5" });
      expect(run.status).toBe("partial");
      expect(run.warnings.some((w) => w.includes("max_uses_exceeded"))).toBe(true);
      expect(isCleanObservation(run)).toBe(false);
    });

    it("resumes pause_turn until end_turn", async () => {
      let calls = 0;
      const run = await claudeRun("test query", {
        callApi: async () => {
          calls++;
          if (calls === 1) {
            return {
              model: "claude-sonnet-5-5",
              stop_reason: "pause_turn",
              content: [{ type: "server_tool_use", name: "web_search", input: { query: "q1" } }],
            };
          }
          return {
            model: "claude-sonnet-5-5",
            stop_reason: "end_turn",
            content: [{ type: "text", text: "Completed after resume." }],
          };
        },
      });
      expect(calls).toBe(2);
      expect(run.status).toBe("ok");
      expect(run.answer).toBe("Completed after resume.");
    });
  });

  describe("Perplexity Agent API", () => {
    it("captures search_results metadata without fabricating sources_seen", () => {
      const fixture: PerplexityAgentResponse = {
        model: "perplexity/sonar",
        status: "completed",
        output_text: "Perplexity answer.",
        search_results: [
          {
            url: "https://automatelab.tech/",
            title: "AutomateLab",
            snippet: "Long-tail SEO blog",
            last_updated: "2026-11-20",
          },
        ],
      };

      const run = parsePerplexityAgentResponse(fixture, {
        modelId: "perplexity/sonar",
        geo: "US",
        language: "en",
      });
      expect(run.status).toBe("ok");
      expect(run.sources_seen).toEqual([]);
      expect(run.citations).toHaveLength(1);
      expect(run.citations[0]!.cited_text).toBe("Long-tail SEO blog");
      expect(run.citations[0]!.page_age).toBe("2026-11-20");
    });
  });

  describe("SerpApi AI Overview & Google AI Mode", () => {
    it("retries once when page_token expires and succeeds", async () => {
      let step = 0;
      const run = await serpapiAiOverviewRun("what is mcp", {
        callApi: async (params): Promise<SerpApiGoogleResponse> => {
          step++;
          if (params.engine === "google" && step === 1) {
            return { ai_overview: { page_token: "tok_expired" } };
          }
          if (params.engine === "google_ai_overview" && params.page_token === "tok_expired") {
            return { error: "page_token has expired" };
          }
          if (params.engine === "google") {
            return { ai_overview: { page_token: "tok_fresh" } };
          }
          return {
            ai_overview: {
              text_blocks: [{ text: "MCP is Model Context Protocol." }],
              references: [{ link: "https://modelcontextprotocol.io/", title: "MCP" }],
            },
          };
        },
      });

      expect(run.status).toBe("ok");
      expect(run.surface).toBe("serp_capture");
      expect(run.capture_method).toBe("serpapi");
      expect(run.citations).toHaveLength(1);
      expect(run.warnings.some((w) => w.includes("retried"))).toBe(true);
    });

    it("returns status=error on double failure rather than empty not-cited", async () => {
      const run = await serpapiAiOverviewRun("what is mcp", {
        callApi: async (params): Promise<SerpApiGoogleResponse> => {
          if (params.engine === "google") {
            return { ai_overview: { page_token: "tok_bad" } };
          }
          return { error: "page_token expired" };
        },
      });

      expect(run.status).toBe("error");
      expect(isCleanObservation(run)).toBe(false);
    });

    it("captures related_questions in Google AI Mode", () => {
      const fixture: GoogleAiModeResponse = {
        ai_mode: {
          text_blocks: [{ text: "AI Mode summary." }],
          references: [{ link: "https://automatelab.tech/", title: "AutomateLab" }],
          related_questions: [{ question: "How does MCP work?" }],
        },
      };
      const run = parseGoogleAiModeResponse(fixture);
      expect(run.status).toBe("ok");
      expect(run.queries[0]!.origin).toBe("serp_related");
      expect(run.citations).toHaveLength(1);
    });
  });

  describe("Gate G1 invariants", () => {
    it("excludes status=partial and status=error runs from Citation Rate", () => {
      const okCited = parseOpenAiResponse(
        {
          status: "completed",
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: "ok",
                  annotations: [{ type: "url_citation", url: "https://automatelab.tech/a" }],
                },
              ],
            },
          ],
        },
        { modelId: "gpt-5-search-api" },
      );
      const partialCited = parseAnthropicResponse(
        {
          stop_reason: "end_turn",
          content: [
            {
              type: "web_search_tool_result",
              content: { type: "web_search_tool_result_error", error_code: "max_uses_exceeded" },
            },
            {
              type: "text",
              text: "partial",
              citations: [{ url: "https://automatelab.tech/b" }],
            },
          ],
        },
        { modelId: "claude-sonnet-5-5" },
      );

      const { rate, cited, total } = computeCitationRate([okCited, partialCited], "automatelab.tech");
      expect(total).toBe(1);
      expect(cited).toBe(1);
      expect(rate).toBe(1);
    });

    it("contains zero legacy request shapes in adapters", async () => {
      for (const file of ["openai.ts", "perplexity.ts", "gemini.ts", "anthropic.ts"]) {
        const src = await readFile(join(ADAPTER_DIR, file), "utf8");
        expect(src).not.toMatch(/web_search_preview|sonar-pro|gpt-4o|claude-sonnet-4-7/);
      }
    });
  });
});
