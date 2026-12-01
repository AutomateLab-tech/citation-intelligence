import { normalizeIsoDate } from "./csv.js";

/**
 * Parser for nginx / Apache "combined" access log lines:
 *
 *   IP - - [10/Oct/2026:13:55:36 -0700] "GET /path HTTP/1.1" 200 2326 "referer" "UA"
 *
 * Also tolerates the common variants: vhost-prefixed lines, missing
 * referer/UA fields, and `-` for bytes. Malformed lines are skipped with a
 * warning, never guessed into shape.
 */

export type ParsedLogHit = {
  date: string;
  timestamp: string | null;
  ip: string;
  method: string | null;
  path: string;
  status: number | null;
  bytes: number | null;
  referer: string | null;
  ua: string;
  /** The original line, kept for dedupe and auditability. */
  raw: string;
};

export type LogParseResult = {
  hits: ParsedLogHit[];
  warnings: string[];
};

// Combined format, with optional vhost prefix and optional referer/UA fields.
const COMBINED_RE =
  /^(?:<?\S+>? )?(?<ip>[0-9a-fA-F:.]+) \S+ \S+ \[(?<time>[^\]]+)\] "(?<request>[^"]*)" (?<status>\d{3}|-) (?<bytes>\d+|-)(?: "(?<referer>[^"]*)" "(?<ua>[^"]*)")?/;

/** `10/Oct/2026:13:55:36 -0700` → ISO-8601 UTC (null when unparseable). */
export function parseClfTimestamp(raw: string): string | null {
  const m = raw.match(/^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})\s*([+-]\d{4})?$/);
  if (!m) return null;
  const [, day, mon, year, hh, mm, ss, tz] = m;
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const monthIdx = months.indexOf(mon!.toLowerCase());
  if (monthIdx === -1) return null;
  const offset = tz ?? "+0000";
  const isoLike = `${year}-${String(monthIdx + 1).padStart(2, "0")}-${day}T${hh}:${mm}:${ss}${offset}`;
  const parsed = new Date(isoLike);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function parseCombinedLog(raw: string): LogParseResult {
  const warnings: string[] = [];
  const hits: ParsedLogHit[] = [];
  const lines = raw.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;

    const m = line.match(COMBINED_RE);
    if (!m?.groups) {
      warnings.push(`line ${i + 1}: does not match combined log format — skipped`);
      continue;
    }

    const timestamp = parseClfTimestamp(m.groups.time!);
    const date = timestamp ? timestamp.slice(0, 10) : null;
    if (!timestamp || !date) {
      warnings.push(`line ${i + 1}: unparseable timestamp '${m.groups.time}' — skipped`);
      continue;
    }

    const request = m.groups.request ?? "";
    const reqParts = request.split(" ");
    const method = reqParts.length >= 2 ? reqParts[0]! : null;
    const path = reqParts.length >= 2 ? reqParts[1]! : request;
    const statusRaw = m.groups.status!;
    const status = /^\d{3}$/.test(statusRaw) ? Number(statusRaw) : null;
    const bytesRaw = m.groups.bytes!;
    const bytes = /^\d+$/.test(bytesRaw) ? Number(bytesRaw) : null;

    hits.push({
      date,
      timestamp,
      ip: m.groups.ip!,
      method,
      path,
      status,
      bytes,
      referer: m.groups.referer && m.groups.referer !== "-" ? m.groups.referer : null,
      ua: m.groups.ua && m.groups.ua !== "-" ? m.groups.ua : "",
      raw: line,
    });
  }

  return { hits, warnings };
}

export { normalizeIsoDate };
