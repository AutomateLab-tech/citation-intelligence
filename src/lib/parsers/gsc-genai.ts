import { normalizeHeader, normalizeIsoDate, parseCsv } from "./csv.js";
import type { OfficialDimension } from "../store/official.js";
import type { ParsedOfficialRow, ParseResult } from "./bing-ai-performance.js";

const DATE_ALIASES = new Set(["date", "day"]);
const PAGE_ALIASES = new Set(["page", "top_pages", "url", "landing_page"]);
const COUNTRY_ALIASES = new Set(["country", "countries"]);
const DEVICE_ALIASES = new Set(["device", "devices"]);
const IMPRESSIONS_ALIASES = new Set(["impressions", "impr"]);
const CLICKS_ALIASES = new Set(["clicks"]);

function findCol(headers: string[], aliases: Set<string>): string | undefined {
  return headers.find((h) => aliases.has(normalizeHeader(h)));
}

/**
 * Parse a Google Search Console Generative AI performance report CSV export.
 *
 * Contract: impressions-only. This parser can NEVER emit a `citations` metric
 * for `google_search`. If a `clicks` column is present in an export, it is
 * recorded with `metric_available: false` because GSC Gen AI reports do not
 * supply clicks.
 */
export function parseGscGenAiCsv(raw: string): ParseResult {
  const { headers, rows } = parseCsv(raw);
  const warnings: string[] = [];
  if (headers.length === 0 || rows.length === 0) {
    return { rows: [], warnings: ["empty CSV file"] };
  }

  const dateCol = findCol(headers, DATE_ALIASES);
  const imprCol = findCol(headers, IMPRESSIONS_ALIASES);
  if (!dateCol) {
    return { rows: [], warnings: ["missing required date column in GSC Gen AI CSV"] };
  }
  if (!imprCol) {
    return { rows: [], warnings: ["missing required impressions column in GSC Gen AI CSV"] };
  }

  const pageCol = findCol(headers, PAGE_ALIASES);
  const countryCol = findCol(headers, COUNTRY_ALIASES);
  const deviceCol = findCol(headers, DEVICE_ALIASES);
  const clicksCol = findCol(headers, CLICKS_ALIASES);

  const out: ParsedOfficialRow[] = [];

  for (let i = 0; i < rows.length; i++) {
    const rawRow = rows[i]!;
    const date = normalizeIsoDate(rawRow[dateCol]);
    if (!date) {
      warnings.push(`row ${i + 2}: missing or invalid date '${rawRow[dateCol] ?? ""}' — skipped`);
      continue;
    }

    const impr = Number((rawRow[imprCol] ?? "").replace(/,/g, ""));
    if (!Number.isFinite(impr) || impr < 0) {
      warnings.push(`row ${i + 2}: invalid impressions '${rawRow[imprCol] ?? ""}' — skipped`);
      continue;
    }

    let dimension: OfficialDimension = "date";
    let dimensionValue = date;
    if (pageCol && rawRow[pageCol]) {
      dimension = "page";
      dimensionValue = rawRow[pageCol]!;
    } else if (countryCol && rawRow[countryCol]) {
      dimension = "country";
      dimensionValue = rawRow[countryCol]!;
    } else if (deviceCol && rawRow[deviceCol]) {
      dimension = "device";
      dimensionValue = rawRow[deviceCol]!;
    }

    out.push({
      platform: "google_search",
      date,
      metric: "impressions",
      dimension,
      dimension_value: dimensionValue,
      value: impr,
      metric_available: true,
      raw_row: rawRow,
    });

    if (clicksCol && rawRow[clicksCol] !== undefined && rawRow[clicksCol] !== "") {
      const clicks = Number(rawRow[clicksCol]!.replace(/,/g, ""));
      if (Number.isFinite(clicks) && clicks >= 0) {
        out.push({
          platform: "google_search",
          date,
          metric: "clicks",
          dimension,
          dimension_value: dimensionValue,
          value: clicks,
          metric_available: false,
          raw_row: rawRow,
        });
      }
    }
  }

  return { rows: out, warnings };
}
