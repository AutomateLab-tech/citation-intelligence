import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Bot registry for layer L5 (crawler intelligence).
 *
 * Verification rule (decision D4): a bot hit is `bot_verified: true` ONLY when
 * its IP is inside a published range list we loaded from a range file. No CIDR
 * is hardcoded here — shipping guessed ranges would be exactly the
 * "assumed true" failure this layer exists to prevent. Instead every family
 * carries the first-party URL its ranges come from, and the user (or a future
 * fetch step) populates `<ranges dir>/<range_file>.txt`.
 *
 * Families whose first-party range list is NOT confirmed (Anthropic, Common
 * Crawl, Apple, ByteDance, Meta) ship `range_status: "unverified"`: their hits
 * are reported as "user-agent match only", never as verified.
 */

export type BotFamily = {
  /** Stable family id, also the range-file stem (e.g. `openai.txt`). */
  family: string;
  operator: string;
  /** User-Agent tokens that identify this family. Longest tokens match first. */
  tokens: string[];
  range_file: string;
  /** First-party URL the published ranges come from, or null when unconfirmed. */
  range_source_url: string | null;
  range_status: "first_party_documented" | "unverified";
  note?: string;
};

export const BOT_FAMILIES: readonly BotFamily[] = [
  {
    family: "openai",
    operator: "OpenAI",
    tokens: ["OAI-SearchBot", "ChatGPT-User", "GPTBot"],
    range_file: "openai.txt",
    range_source_url: "https://platform.openai.com/docs/bots",
    range_status: "first_party_documented",
  },
  {
    family: "google",
    operator: "Google",
    tokens: ["Googlebot"],
    range_file: "googlebot.txt",
    range_source_url: "https://developers.google.com/static/search/apis/ipranges/googlebot.json",
    range_status: "first_party_documented",
  },
  {
    family: "bing",
    operator: "Microsoft",
    tokens: ["Bingbot"],
    range_file: "bingbot.txt",
    range_source_url: "https://www.bing.com/webmasters/help/verify-bingbot-8c8e0f1d",
    range_status: "first_party_documented",
  },
  {
    family: "perplexity",
    operator: "Perplexity",
    tokens: ["PerplexityBot", "Perplexity-User"],
    range_file: "perplexity.txt",
    range_source_url: "https://docs.perplexity.ai/docs/resources/perplexity-crawlers",
    range_status: "first_party_documented",
  },
  {
    family: "anthropic",
    operator: "Anthropic",
    tokens: ["Claude-SearchBot", "Claude-User", "Claude-Web", "ClaudeBot"],
    range_file: "claude.txt",
    range_source_url: null,
    range_status: "unverified",
    note: "no first-party range list confirmed; claude.com/crawling/bots.json is third-party reported and does not distinguish bots — user-agent match only",
  },
  {
    family: "commoncrawl",
    operator: "Common Crawl",
    tokens: ["CCBot"],
    range_file: "ccbot.txt",
    range_source_url: null,
    range_status: "unverified",
    note: "no stable published IP list confirmed — user-agent match only",
  },
  {
    family: "apple",
    operator: "Apple",
    tokens: ["Applebot", "Applebot-Extended"],
    range_file: "applebot.txt",
    range_source_url: null,
    range_status: "unverified",
    note: "no stable published IP list confirmed — user-agent match only",
  },
  {
    family: "bytedance",
    operator: "ByteDance",
    tokens: ["Bytespider"],
    range_file: "bytespider.txt",
    range_source_url: null,
    range_status: "unverified",
    note: "no stable published IP list confirmed — user-agent match only",
  },
  {
    family: "meta",
    operator: "Meta",
    tokens: ["Meta-ExternalAgent", "meta-externalagent"],
    range_file: "meta.txt",
    range_source_url: null,
    range_status: "unverified",
    note: "no stable published IP list confirmed — user-agent match only",
  },
];

/** Longest token first so `ChatGPT-User` wins over any shorter overlap. */
const TOKEN_TO_FAMILY: ReadonlyArray<{ token: string; family: BotFamily }> = BOT_FAMILIES.flatMap(
  (family) => family.tokens.map((token) => ({ token, family })),
).sort((a, b) => b.token.length - a.token.length);

export type BotMatch = {
  token: string;
  family: string;
  operator: string;
  familyRangeStatus: BotFamily["range_status"];
  rangeSourceUrl: string | null;
  note?: string;
};

/** Match a User-Agent string against the registry. Case-insensitive, token-boundary. */
export function matchBotFromUa(ua: string): BotMatch | null {
  if (!ua) return null;
  for (const { token, family } of TOKEN_TO_FAMILY) {
    const re = new RegExp(`(^|[^A-Za-z0-9_-])${escapeRe(token)}([^A-Za-z0-9_-]|$)`, "i");
    if (re.test(ua)) {
      return {
        token,
        family: family.family,
        operator: family.operator,
        familyRangeStatus: family.range_status,
        rangeSourceUrl: family.range_source_url,
        note: family.note,
      };
    }
  }
  return null;
}

export function familyByRangeFile(rangeFile: string): BotFamily | undefined {
  return BOT_FAMILIES.find((f) => f.range_file === rangeFile);
}

export type LoadedBotRanges = {
  family: string;
  range_file: string;
  cidrs: string[];
  /** Where the ranges were declared to come from (`# source:` header), if stated. */
  declared_source_url: string | null;
  /** Date the file declares the ranges were verified (`# verified:` header). */
  verified_on: string | null;
};

export type RangeLoadResult = {
  byFamily: Map<string, LoadedBotRanges>;
  warnings: string[];
  filesLoaded: string[];
};

/**
 * Load range files from a directory. Expected file format (one family per
 * file, named after `BotFamily.range_file`):
 *
 *   # source: https://platform.openai.com/docs/bots
 *   # verified: 2026-11-30
 *   23.98.142.0/24
 *   2600:1f98::/36
 *
 * A missing directory or missing file simply means "unverified" — it is never
 * an error, and never assumed true.
 */
export async function loadBotRanges(rangesDir: string): Promise<RangeLoadResult> {
  const byFamily = new Map<string, LoadedBotRanges>();
  const warnings: string[] = [];
  const filesLoaded: string[] = [];

  let entries: string[];
  try {
    entries = await readdir(rangesDir);
  } catch {
    warnings.push(
      `no bot range files found under '${rangesDir}' — all crawler hits will be bot_verified:false (user-agent match only)`,
    );
    return { byFamily, warnings, filesLoaded };
  }

  for (const family of BOT_FAMILIES) {
    let raw: string;
    try {
      raw = await readFile(join(rangesDir, family.range_file), "utf8");
    } catch {
      if (family.range_status === "first_party_documented") {
        warnings.push(
          `range file '${family.range_file}' missing — ${family.operator} hits will be bot_verified:false; ranges are published at ${family.range_source_url}`,
        );
      }
      continue;
    }

    const cidrs: string[] = [];
    let declaredSource: string | null = null;
    let verifiedOn: string | null = null;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("#")) {
        const src = trimmed.match(/^#\s*source:\s*(\S+)/i);
        if (src) declaredSource = src[1]!;
        const ver = trimmed.match(/^#\s*verified:\s*(\S+)/i);
        if (ver) verifiedOn = ver[1]!;
        continue;
      }
      if (/^\/?(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(trimmed) || trimmed.includes(":")) {
        cidrs.push(trimmed);
      }
    }

    if (cidrs.length === 0) {
      warnings.push(`range file '${family.range_file}' contains no CIDR entries — treated as missing`);
      continue;
    }

    byFamily.set(family.family, {
      family: family.family,
      range_file: family.range_file,
      cidrs,
      declared_source_url: declaredSource ?? family.range_source_url,
      verified_on: verifiedOn,
    });
    filesLoaded.push(family.range_file);
  }

  if (filesLoaded.length === 0) {
    warnings.push(
      `no usable bot range files under '${rangesDir}' — all crawler hits will be bot_verified:false (user-agent match only)`,
    );
  }

  return { byFamily, warnings, filesLoaded };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
