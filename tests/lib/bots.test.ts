import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadBotRanges, matchBotFromUa, BOT_FAMILIES } from "../../src/lib/bots/ranges.js";
import { ipInCidr, verifyBotHit } from "../../src/lib/bots/verify.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ci-bots-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("CI-041 bot UA matching", () => {
  it("matches known AI bots by token, case-insensitively", () => {
    expect(matchBotFromUa("Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://x)")?.token).toBe("PerplexityBot");
    expect(matchBotFromUa("Mozilla/5.0 (compatible; gptbot/1.0)")?.family).toBe("openai");
    expect(matchBotFromUa("Googlebot/2.1 (+http://www.google.com/bot.html)")?.family).toBe("google");
    expect(matchBotFromUa("Mozilla/5.0 (compatible; bingbot/2.0)")?.family).toBe("bing");
    expect(matchBotFromUa("Mozilla/5.0 (Windows NT 10.0) Chrome/120.0")).toBeNull();
    expect(matchBotFromUa("")).toBeNull();
  });

  it("longer tokens win over shorter overlaps", () => {
    // "OAI-SearchBot" must not be swallowed by anything shorter.
    const match = matchBotFromUa("Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)");
    expect(match?.token).toBe("OAI-SearchBot");
  });
});

describe("CI-041 CIDR matching", () => {
  it("matches IPv4 in v4 CIDRs and IPv6 in v6 CIDRs", () => {
    expect(ipInCidr("52.4.5.6", "52.4.0.0/16")).toBe(true);
    expect(ipInCidr("52.5.5.6", "52.4.0.0/16")).toBe(false);
    expect(ipInCidr("52.4.5.6", "52.4.5.6")).toBe(true); // bare IP = /32
    // /36 keeps 4 bits of the third group: 0abc is inside, 1234 is outside.
    expect(ipInCidr("2600:1f98:0abc::1", "2600:1f98::/36")).toBe(true);
    expect(ipInCidr("2600:1f98:1234::1", "2600:1f98::/36")).toBe(false);
    expect(ipInCidr("2600:1f99::1", "2600:1f98::/36")).toBe(false);
    // IPv4-mapped IPv6 works against v4 CIDRs
    expect(ipInCidr("::ffff:52.4.5.6", "52.4.0.0/16")).toBe(true);
    // nonsense never matches
    expect(ipInCidr("not-an-ip", "52.4.0.0/16")).toBe(false);
    expect(ipInCidr("52.4.5.6", "not-a-cidr")).toBe(false);
  });
});

describe("CI-041 bot verification", () => {
  it("valid PerplexityBot UA with an unlisted IP → bot_verified:false (done test)", () => {
    const ranges = new Map([
      [
        "perplexity",
        {
          family: "perplexity",
          range_file: "perplexity.txt",
          cidrs: ["216.240.0.0/18"],
          declared_source_url: "https://docs.perplexity.ai/docs/resources/perplexity-crawlers",
          verified_on: "2026-11-30",
        },
      ],
    ]);
    const result = verifyBotHit({
      ua: "Mozilla/5.0 (compatible; PerplexityBot/1.0)",
      ip: "8.8.8.8", // not inside the published range
      ranges,
    });
    expect(result.matched_ua).toBe(true);
    expect(result.bot_verified).toBe(false);
    expect(result.verification).toBe("ua_match_only");
    expect(result.caveat).toContain("outside every published");
  });

  it("a listed IP verifies", () => {
    const ranges = new Map([
      [
        "perplexity",
        {
          family: "perplexity",
          range_file: "perplexity.txt",
          cidrs: ["216.240.0.0/18"],
          declared_source_url: null,
          verified_on: null,
        },
      ],
    ]);
    const result = verifyBotHit({
      ua: "Mozilla/5.0 (compatible; PerplexityBot/1.0)",
      ip: "216.240.10.10",
      ranges,
    });
    expect(result.bot_verified).toBe(true);
    expect(result.verification).toBe("ip_in_published_range");
  });

  it("unknown UA → not_a_known_bot, never verified", () => {
    const result = verifyBotHit({ ua: "Mozilla/5.0 Chrome", ip: "1.1.1.1", ranges: new Map() });
    expect(result.verification).toBe("not_a_known_bot");
    expect(result.bot_verified).toBe(false);
  });

  it("range file missing → all results false with a warning, never assumed true (done test)", async () => {
    const emptyDir = await makeTempDir(); // exists, but no range files
    const load = await loadBotRanges(emptyDir);
    expect(load.filesLoaded).toEqual([]);
    expect(load.warnings.length).toBeGreaterThan(0);
    expect(load.warnings.some((w) => w.includes("bot_verified:false"))).toBe(true);

    // Claude family is unverified by design: no first-party source confirmed.
    const claude = verifyBotHit({
      ua: "Mozilla/5.0 (compatible; ClaudeBot/1.0)",
      ip: "1.2.3.4",
      ranges: load.byFamily,
    });
    expect(claude.bot_verified).toBe(false);
    expect(claude.verification).toBe("ua_match_only");
    expect(claude.caveat).toContain("user-agent match only");
  });

  it("loads range files with source/verified headers and applies them", async () => {
    const dir = await makeTempDir();
    await writeFile(
      join(dir, "perplexity.txt"),
      "# source: https://docs.perplexity.ai/docs/resources/perplexity-crawlers\n# verified: 2026-11-30\n216.240.0.0/18\nnot-a-cidr-line\n",
      "utf8",
    );
    const load = await loadBotRanges(dir);
    expect(load.filesLoaded).toContain("perplexity.txt");
    const loaded = load.byFamily.get("perplexity")!;
    expect(loaded.cidrs).toEqual(["216.240.0.0/18"]);
    expect(loaded.declared_source_url).toContain("docs.perplexity.ai");
    expect(loaded.verified_on).toBe("2026-11-30");

    const hit = verifyBotHit({
      ua: "PerplexityBot/1.0",
      ip: "216.240.1.2",
      ranges: load.byFamily,
    });
    expect(hit.bot_verified).toBe(true);
    expect(hit.range_verified_on).toBe("2026-11-30");
  });

  it("every documented first-party family has a source URL; unverified families say so", () => {
    for (const family of BOT_FAMILIES) {
      if (family.range_status === "first_party_documented") {
        expect(family.range_source_url).toMatch(/^https:\/\//);
      } else {
        expect(family.note).toBeTruthy();
      }
    }
  });
});
