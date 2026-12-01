import { normalizeHeader, normalizeIsoDate, parseCsv } from "./csv.js";
import type { OfficialDimension, OfficialMetricName } from "../store/official.js";

export type ParsedOfficialRow = {
  platform: "bing" | "google_search";
  date: string;
  metric: OfficialMetricName;
  dimension: OfficialDimension;
  dimension_value: string;
  value: number;
  metric_available: boolean;
  raw_row: Record<string, string>;
};

export type ParseResult = {
  rows: ParsedOfficialRow[];
  warnings: string[];
};

const DATE_ALIASES = new Set(["date", "day", "period", "report_date"]);
const PAGE_ALIASES = new Set(["page", "url", "cited_url", "cited_page", "landing_page"]);
const QUERY_ALIASES = new Set(["grounding_query", "query", "key_phrase", "phrase"]);
const TOPIC_ALIASES = new Set(["topic", "topic_portfolio"]);
const COUNTRY_ALIASES = new Set(["country", "market", "region"]);
const DEVICE_ALIASES = new Set(["device"]);
const CITATION_ALIASES = new Set(["citations", "citation_count", "cited_count", "count"]);

function findCol(headers: string[], aliases: Set<string>): string | undefined {
  return headers.find((h) => aliases.has(normalizeHeader(h)));
}

/**
 * Parse a Bing Webmaster Tools AI Performance CSV export.
 * Grounding queries are stored strictly in `dimension: "grounding_query"`
 * and never joined to the prompt set.
 */
export function parseBingAiPerformanceCsv(raw: string): ParseResult {
  const { headers, rows } = parseCsv(raw);
  const warnings: string[] = [];
  if (headers.length === 0 || rows.length === 0) {
    return { rows: [], warnings: ["empty CSV file"] };
  }

  const dateCol = findCol(headers, DATE_ALIASES);
  const citationCol = findCol(headers, CITATION_ALIASES);
  if (!dateCol) {
    return { rows: [], warnings: ["missing required date column in Bing AI Performance CSV"] };
  }
  if (!citationCol) {
    return { rows: [], warnings: ["missing required citations column in Bing AI Performance CSV"] };
  }

  const pageCol = findCol(headers, PAGE_ALIASES);
  const queryCol = findCol(headers, QUERY_ALIASES);
  const topicCol = findCol(headers, TOPIC_ALIASES);
  const countryCol = findCol(headers, COUNTRY_ALIASES);
  const deviceCol = findCol(headers, DEVICE_ALIASES);

  const out: ParsedOfficialRow[] = [];

  for (let i = 0; i < rows.length; i++) {
    const rawRow = rows[i]!;
    const date = normalizeIsoDate(rawRow[dateCol]);
    if (!date) {
      warnings.push(`row ${i + 2}: missing or invalid date '${rawRow[dateCol] ?? ""}' — skipped`);
      continue;
    }

    const val = Number((rawRow[citationCol] ?? "").replace(/,/g, ""));
    if (!Number.isFinite(val) || val < 0) {
      warnings.push(`row ${i + 2}: invalid citation count '${rawRow[citationCol] ?? ""}' — skipped`);
      continue;
    }

    let dimension: OfficialDimension = "date";
    let dimensionValue = date;
    if (queryCol && rawRow[queryCol]) {
      dimension = "grounding_query";
      dimensionValue = rawRow[queryCol]!;
    } else if (pageCol && rawRow[pageCol]) {
      dimension = "page";
      dimensionValue = rawRow[pageCol]!;
    } else if (topicCol && rawRow[topicCol]) {
      dimension = "topic";
      dimensionValue = rawRow[topicCol]!;
    } else if (countryCol && rawRow[countryCol]) {
      dimension = "country";
      dimensionValue = rawRow[countryCol]!;
    } else if (deviceCol && rawRow[deviceCol]) {
      dimension = "device";
      dimensionValue = rawRow[deviceCol]!;
    }

    out.push({
      platform: "bing",
      date,
      metric: "citations",
      dimension,
      dimension_value: dimensionValue,
      value: val,
      metric_available: true,
      raw_row: rawRow,
    });
  }

  return { rows: out, warnings };
}
