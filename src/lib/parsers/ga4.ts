import { normalizeHeader, normalizeIsoDate, parseCsv } from "./csv.js";
import { registeredDomain } from "../domains.js";

/**
 * Referral analytics CSV parser (GA4 Traffic acquisition export first, any
 * `date,source[,medium],sessions[,conversions]` CSV second).
 *
 * Classification rules:
 * - sources on the canonical AI list (domain match) → class `ai`
 * - empty / "(direct)" / "(not set)" → class `unattributed` — NEVER `direct`,
 *   because GA4 cannot distinguish typed traffic from copy-paste traffic
 * - everything else → class `other`, and it is counted, never dropped
 */

/** Canonical AI referral sources. Ambiguous multi-purpose domains (bing.com, google.com) are deliberately NOT here. */
export const AI_REFERRAL_SOURCES: ReadonlyArray<{ domain: string; canonical: string }> = [
  { domain: "chatgpt.com", canonical: "ChatGPT" },
  { domain: "chat.openai.com", canonical: "ChatGPT" },
  { domain: "perplexity.ai", canonical: "Perplexity" },
  { domain: "gemini.google.com", canonical: "Gemini" },
  { domain: "copilot.microsoft.com", canonical: "Copilot" },
  { domain: "claude.ai", canonical: "Claude" },
];

export type ReferralSourceClass = "ai" | "unattributed" | "other";

export type ParsedReferralRow = {
  date: string;
  source: string;
  medium: string | null;
  source_class: ReferralSourceClass;
  ai_canonical: string | null;
  landing_page: string | null;
  sessions: number;
  engaged_sessions: number | null;
  conversions: number | null;
  raw_row: Record<string, string>;
};

export type ReferralParseResult = {
  rows: ParsedReferralRow[];
  warnings: string[];
};

const DATE_ALIASES = new Set(["date", "day", "session_date"]);
const SOURCE_ALIASES = new Set(["source", "session_source", "referral_source", "referrer", "referral_path"]);
const MEDIUM_ALIASES = new Set(["medium", "session_medium"]);
const SOURCE_MEDIUM_ALIASES = new Set(["source_medium", "session_source_medium", "source___medium", "session_source___medium"]);
const LANDING_ALIASES = new Set([
  "landing_page",
  "session_landing_page",
  "session_landing_page_query_string",
  "landing_page_query_string",
  "page_path",
  "page_location",
  "request_uri",
]);
const SESSIONS_ALIASES = new Set(["sessions", "session_count", "visits", "session_default_channel_group"]);
const ENGAGED_ALIASES = new Set(["engaged_sessions", "engaged_session"]);
const CONVERSIONS_ALIASES = new Set(["conversions", "key_events", "conversions_key_events"]);
const UNATTRIBUTED_SOURCES = new Set(["", "direct", "(direct)", "none", "(none)", "(not set)", "(other)"]);

function findCol(headers: string[], aliases: Set<string>): string | undefined {
  return headers.find((h) => aliases.has(normalizeHeader(h)));
}

function classifyReferralSource(
  source: string,
): { source_class: ReferralSourceClass; ai_canonical: string | null } {
  const trimmed = source.trim();
  if (UNATTRIBUTED_SOURCES.has(trimmed.toLowerCase())) {
    return { source_class: "unattributed", ai_canonical: null };
  }
  const host = trimmed.toLowerCase().replace(/^https?:\/\//, "").split("/")[0]!;
  const domain = registeredDomain(host);
  for (const entry of AI_REFERRAL_SOURCES) {
    // Exact registrable-domain match, or an explicit subdomain of a listed host
    // (gemini.google.com is itself a subdomain, so compare full hosts too).
    if (host === entry.domain || domain === entry.domain || host.endsWith(`.${entry.domain}`)) {
      return { source_class: "ai", ai_canonical: entry.canonical };
    }
  }
  return { source_class: "other", ai_canonical: null };
}

function parseNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const cleaned = raw.replace(/,/g, "").trim();
  if (cleaned === "" || cleaned === "-") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function splitSourceMedium(combined: string): { source: string; medium: string | null } {
  const idx = combined.indexOf("/");
  if (idx === -1) return { source: combined.trim(), medium: null };
  const source = combined.slice(0, idx).trim();
  const medium = combined.slice(idx + 1).trim();
  return { source, medium: medium === "" ? null : medium };
}

/**
 * Parse a referral analytics CSV. `defaultDate` is applied to rows that have no
 * date column (the GA4 Traffic acquisition export has none) — without it such
 * rows are skipped with a warning rather than silently stamped with today.
 */
export function parseReferralCsv(
  raw: string,
  options: { defaultDate?: string } = {},
): ReferralParseResult {
  const warnings: string[] = [];
  const { headers, rows } = parseCsv(raw);
  if (headers.length === 0 || rows.length === 0) {
    return { rows: [], warnings: ["empty CSV file"] };
  }

  const dateCol = findCol(headers, DATE_ALIASES);
  const sourceCol = findCol(headers, SOURCE_ALIASES);
  const mediumCol = findCol(headers, MEDIUM_ALIASES);
  const sourceMediumCol = findCol(headers, SOURCE_MEDIUM_ALIASES);
  const landingCol = findCol(headers, LANDING_ALIASES);
  const sessionsCol = findCol(headers, SESSIONS_ALIASES);
  const engagedCol = findCol(headers, ENGAGED_ALIASES);
  const conversionsCol = findCol(headers, CONVERSIONS_ALIASES);

  if (!sourceCol && !sourceMediumCol) {
    return { rows: [], warnings: ["no source or source/medium column found in referral CSV"] };
  }
  if (!sessionsCol) {
    return { rows: [], warnings: ["no sessions column found in referral CSV"] };
  }
  if (!dateCol && !options.defaultDate) {
    return {
      rows: [],
      warnings: ["CSV has no date column and no default_date was supplied — refusing to guess dates"],
    };
  }
  const fallbackDate = options.defaultDate ? normalizeIsoDate(options.defaultDate) : null;
  if (options.defaultDate && !fallbackDate) {
    return { rows: [], warnings: [`invalid default_date '${options.defaultDate}'`] };
  }

  const out: ParsedReferralRow[] = [];

  for (let i = 0; i < rows.length; i++) {
    const rawRow = rows[i]!;
    const rowNo = i + 2;

    const combined = sourceMediumCol ? (rawRow[sourceMediumCol] ?? "") : "";
    let source: string;
    let medium: string | null;
    if (sourceMediumCol && combined.trim() !== "") {
      const split = splitSourceMedium(combined);
      source = split.source;
      medium = split.medium;
    } else {
      source = (rawRow[sourceCol!] ?? "").trim();
      medium = mediumCol ? (rawRow[mediumCol] ?? "").trim() || null : null;
    }

    const sessions = parseNumber(rawRow[sessionsCol!]);
    if (sessions === null) {
      warnings.push(`row ${rowNo}: missing or invalid session count — skipped`);
      continue;
    }
    if (sessions === 0) {
      // Zero-session rows carry no information and are safe to keep, but GA4
      // exports sometimes contain subtotal padding rows; keep them only when
      // they name a real source.
      if (UNATTRIBUTED_SOURCES.has(source.toLowerCase()) && combined.trim() === "" && !sourceCol) {
        continue;
      }
    }

    const date = dateCol ? normalizeIsoDate(rawRow[dateCol]) : fallbackDate;
    if (!date) {
      warnings.push(`row ${rowNo}: missing or invalid date '${rawRow[dateCol ?? ""] ?? ""}' — skipped`);
      continue;
    }

    const { source_class, ai_canonical } = classifyReferralSource(source);
    const engaged = engagedCol ? parseNumber(rawRow[engagedCol]) : null;
    const conversions = conversionsCol ? parseNumber(rawRow[conversionsCol]) : null;

    out.push({
      date,
      source: source === "" ? "(not set)" : source,
      medium,
      source_class,
      ai_canonical,
      landing_page: landingCol ? rawRow[landingCol] || null : null,
      sessions,
      engaged_sessions: engaged,
      conversions,
      raw_row: rawRow,
    });
  }

  return { rows: out, warnings };
}

export { classifyReferralSource };
