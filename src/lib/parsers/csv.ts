/**
 * Minimal RFC-4180 CSV parser shared across official report importers.
 * Handles UTF-8 BOM, CRLF/LF, and quoted fields with doubled quotes.
 */
export type ParsedCsv = {
  headers: string[];
  rows: Array<Record<string, string>>;
};

function parseCsvLines(raw: string): string[][] {
  const input = raw.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r") {
      if (input[i + 1] === "\n") i++;
      row.push(field.trim());
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field !== "" || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell !== "")) rows.push(row);
  }

  return rows;
}

export function parseCsv(raw: string): ParsedCsv {
  const matrix = parseCsvLines(raw);
  if (matrix.length === 0) return { headers: [], rows: [] };
  const headers = matrix[0]!;
  const rows: Array<Record<string, string>> = [];

  for (let i = 1; i < matrix.length; i++) {
    const cells = matrix[i]!;
    const record: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const h = headers[c];
      if (!h) continue;
      record[h] = cells[c] ?? "";
    }
    rows.push(record);
  }
  return { headers, rows };
}

export function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

export function normalizeIsoDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}
