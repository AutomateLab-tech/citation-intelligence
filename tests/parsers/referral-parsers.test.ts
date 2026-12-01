import { describe, expect, it } from "vitest";
import {
  AI_REFERRAL_SOURCES,
  classifyReferralSource,
  parseReferralCsv,
} from "../../src/lib/parsers/ga4.js";

describe("CI-040 referral CSV parser", () => {
  it("parses a GA4-style Traffic acquisition export with combined source/medium and default_date", () => {
    const csv = [
      "Session primary channel group (Default channel group),Session source/medium,Sessions,Engaged sessions,Conversions",
      "Referral,chatgpt.com / referral,120,45,3",
      "Referral,perplexity.ai / referral,80,20,1",
      "Direct,(direct) / (none),900,100,5",
      "Referral,news.ycombinator.com / referral,30,25,0",
    ].join("\n");

    const result = parseReferralCsv(csv, { defaultDate: "2026-11-28" });
    expect(result.warnings).toEqual([]);
    expect(result.rows).toHaveLength(4);

    const chatgpt = result.rows.find((r) => r.source === "chatgpt.com")!;
    expect(chatgpt.source_class).toBe("ai");
    expect(chatgpt.ai_canonical).toBe("ChatGPT");
    expect(chatgpt.sessions).toBe(120);
    expect(chatgpt.engaged_sessions).toBe(45);
    expect(chatgpt.conversions).toBe(3);
    expect(chatgpt.date).toBe("2026-11-28");

    // A non-AI referrer lands in 'other' and is counted, not dropped.
    const hn = result.rows.find((r) => r.source === "news.ycombinator.com")!;
    expect(hn.source_class).toBe("other");
    expect(hn.sessions).toBe(30);

    // Copy-paste / direct traffic is 'unattributed', never 'direct'.
    const direct = result.rows.find((r) => r.source === "(direct)")!;
    expect(direct.source_class).toBe("unattributed");
  });

  it("parses a plain date,source,medium,sessions CSV with separate columns", () => {
    const csv = [
      "date,source,medium,sessions,conversions,landing page",
      "2026-11-01,claude.ai,referral,12,0,/blog/x",
      "2026-11-01,copilot.microsoft.com,referral,7,2,/tools/y",
      "2026-11-01,(not set),(not set),40,0,",
    ].join("\n");

    const result = parseReferralCsv(csv);
    expect(result.warnings).toEqual([]);
    expect(result.rows).toHaveLength(3);
    expect(result.rows.find((r) => r.source === "claude.ai")!.ai_canonical).toBe("Claude");
    expect(result.rows.find((r) => r.source === "copilot.microsoft.com")!.ai_canonical).toBe("Copilot");
    expect(result.rows.find((r) => r.source === "(not set)")!.source_class).toBe("unattributed");
    expect(result.rows[0]!.landing_page).toBe("/blog/x");
  });

  it("refuses to guess dates when there is no date column and no default_date", () => {
    const csv = "source/medium,sessions\nchatgpt.com / referral,10".replace("source/medium", "Session source/medium");
    const result = parseReferralCsv(csv);
    expect(result.rows).toHaveLength(0);
    expect(result.warnings[0]).toContain("no date column");
  });

  it("skips malformed rows with a warning instead of crashing", () => {
    const csv = [
      "date,source,sessions",
      "2026-11-01,chatgpt.com,not-a-number",
      "2026-11-01,perplexity.ai,5",
    ].join("\n");
    const result = parseReferralCsv(csv);
    expect(result.rows).toHaveLength(1);
    expect(result.warnings.some((w) => w.includes("row 2"))).toBe(true);
  });

  it("empty file yields a warning, not a crash", () => {
    const result = parseReferralCsv("");
    expect(result.rows).toHaveLength(0);
    expect(result.warnings).toContain("empty CSV file");
  });

  it("classifies subdomains of AI hosts and rejects ambiguous multi-purpose domains", () => {
    expect(classifyReferralSource("ab.chatgpt.com").source_class).toBe("ai");
    expect(classifyReferralSource("gemini.google.com").source_class).toBe("ai");
    // bing.com and google.com are multi-purpose: NOT AI sources.
    expect(classifyReferralSource("bing.com").source_class).toBe("other");
    expect(classifyReferralSource("google.com").source_class).toBe("other");
    expect(AI_REFERRAL_SOURCES).toHaveLength(6);
  });
});
