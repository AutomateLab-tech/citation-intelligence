import { normalizeHeader, normalizeIsoDate, parseCsv } from "./csv.js";
import type { ParsedLogHit } from "./combined-log.js";

/**
 * Parser for Cloudflare CSV exports of bot / crawl traffic
 * (Security Events or the AI Crawl Control analytics export).
 *
 * Cloudflare's export columns are not stable across products, so this parser
 * uses a tolerant alias table and skips rows it cannot confidently map rather
 * than guessing. Rows without a date are skipped with a warning.
 */

const DATE_ALIASES = new Set(["date", "timestamp", "datetime", "date_time", "time"]);
const IP_ALIASES = new Set(["ip", "client_ip", "ip_address", "source_ip", "client"]);
const PATH_ALIASES = new Set(["url", "request_url", "path", "uri", "request_path", "host", "request_uri"]);
const METHOD_ALIASES = new Set(["method", "http_method", "request_method"]);
const STATUS_ALIASES = new Set(["status", "http_status", "status_code", "response_status", "edge_response_status"]);
const BYTES_ALIASES = new Set(["bytes", "response_bytes", "content_bytes", "response_body_bytes"]);
const UA_ALIASES = new Set(["user_agent", "ua", "client_request_user_agent", "useragent"]);

function findCol(headers: string[], aliases: Set<string>): string | undefined {
  return headers.find((h) => aliases.has(normalizeHeader(h)));
}

export function parseCloudflareCsv(raw: string): { hits: ParsedLogHit[]; warnings: string[] } {
  const warnings: string[] = [];
  const { headers, rows } = parseCsv(raw);
  if (headers.length === 0 || rows.length === 0) {
    return { hits: [], warnings: ["empty CSV file"] };
  }

  const dateCol = findCol(headers, DATE_ALIASES);
  const ipCol = findCol(headers, IP_ALIASES);
  const pathCol = findCol(headers, PATH_ALIASES);
  const uaCol = findCol(headers, UA_ALIASES);
  const methodCol = findCol(headers, METHOD_ALIASES);
  const statusCol = findCol(headers, STATUS_ALIASES);
  const bytesCol = findCol(headers, BYTES_ALIASES);

  if (!pathCol) {
    return { hits: [], warnings: ["no URL/path column found in Cloudflare CSV"] };
  }
  if (!dateCol) {
    return { hits: [], warnings: ["no date/timestamp column found in Cloudflare CSV"] };
  }

  const hits: ParsedLogHit[] = [];
  for (let i = 0; i < rows.length; i++) {
    const rawRow = rows[i]!;
    const rowNo = i + 2;

    // Cloudflare exports sometimes emit epoch (milli)seconds.
    let date: string | null = null;
    const dateRaw = (rawRow[dateCol!] ?? "").trim();
    if (/^\d{10,13}$/.test(dateRaw)) {
      const epoch = Number(dateRaw);
      const ms = dateRaw.length === 13 ? epoch : epoch * 1000;
      date = new Date(ms).toISOString().slice(0, 10);
    } else {
      date = normalizeIsoDate(dateRaw);
    }
    if (!date) {
      warnings.push(`row ${rowNo}: missing or invalid date '${dateRaw}' — skipped`);
      continue;
    }

    const path = (rawRow[pathCol!] ?? "").trim();
    if (!path) {
      warnings.push(`row ${rowNo}: empty path — skipped`);
      continue;
    }

    const statusRaw = statusCol ? (rawRow[statusCol] ?? "").trim() : "";
    const status = /^\d{3}$/.test(statusRaw) ? Number(statusRaw) : null;
    const bytesRaw = bytesCol ? (rawRow[bytesCol] ?? "").replace(/,/g, "").trim() : "";
    const bytes = /^\d+$/.test(bytesRaw) ? Number(bytesRaw) : null;

    hits.push({
      date,
      timestamp: dateRaw,
      ip: ipCol ? (rawRow[ipCol] ?? "").trim() : "",
      method: methodCol ? (rawRow[methodCol] ?? "").trim() || null : null,
      path,
      status,
      bytes,
      referer: null,
      ua: uaCol ? (rawRow[uaCol] ?? "").trim() : "",
      raw: JSON.stringify(rawRow),
    });
  }

  return { hits, warnings };
}
