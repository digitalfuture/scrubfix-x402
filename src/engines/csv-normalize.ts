import type { CsvNormalizeInput } from "../types.js";

export interface CsvNormalizeResult {
  delimiter: string;
  headers: string[];
  rowCount: number;
  columnCount: number;
  rows: Array<Record<string, string | number | boolean | null>>;
  normalizedCsv: string;
  issuesFixed: string[];
}

function detectDelimiter(csv: string): string {
  const candidates = [",", ";", "\t", "|"];
  const firstLines = csv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 5);
  if (firstLines.length === 0) return ",";

  let best = ",";
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = firstLines.map((line) => {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            i += 1;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (ch === delim && !inQuotes) {
          count += 1;
        }
      }
      return count;
    });

    const total = counts.reduce((a, b) => a + b, 0);
    if (total === 0) continue;
    const min = Math.min(...counts);
    const max = Math.max(...counts);
    const consistencyBonus = min === max ? 10 : 0;
    const score = total + consistencyBonus;
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

function parseRfc4180(csv: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    const next = csv[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else if (ch === "\n" || ch === "\r") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function coerceValue(val: string): string | number | boolean | null {
  if (val === "") return null;
  const lower = val.toLowerCase();
  if (lower === "true") return true;
  if (lower === "false") return false;
  if (lower === "null" || lower === "na" || lower === "n/a") return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(val)) {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return val;
}

function escapeCsvCell(val: string): string {
  if (/[",\r\n]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

export function normalizeCsv(input: CsvNormalizeInput): CsvNormalizeResult {
  if (typeof input.csv !== "string") {
    throw new Error("Field 'csv' must be a string");
  }
  const issuesFixed: string[] = [];
  let raw = input.csv;

  if (raw.charCodeAt(0) === 0xfeff) {
    raw = raw.slice(1);
    issuesFixed.push("stripped_utf8_bom");
  }

  const trimCells = input.trimCells !== false;
  const dropEmptyRows = input.dropEmptyRows !== false;
  const coerceTypes = input.coerceTypes === true;
  const delimiter = input.delimiter && input.delimiter.length === 1 ? input.delimiter : detectDelimiter(raw);
  if (delimiter !== ",") issuesFixed.push(`normalized_delimiter_${delimiter === "\t" ? "tab" : delimiter}`);

  let parsedRows = parseRfc4180(raw, delimiter);
  if (trimCells) {
    let trimmedAny = false;
    parsedRows = parsedRows.map((r) =>
      r.map((c) => {
        const t = c.trim();
        if (t !== c) trimmedAny = true;
        return t;
      })
    );
    if (trimmedAny) issuesFixed.push("trimmed_cells");
  }

  if (dropEmptyRows) {
    const before = parsedRows.length;
    parsedRows = parsedRows.filter((r) => r.some((c) => c.length > 0));
    if (parsedRows.length < before) issuesFixed.push("dropped_empty_rows");
  }

  if (parsedRows.length === 0) {
    return {
      delimiter,
      headers: [],
      rowCount: 0,
      columnCount: 0,
      rows: [],
      normalizedCsv: "",
      issuesFixed,
    };
  }

  const rawHeaders = parsedRows[0];
  const seen = new Map<string, number>();
  let renamedHeaders = false;
  const headers = rawHeaders.map((h, idx) => {
    let name = h.trim();
    if (!name) {
      name = `column_${idx + 1}`;
      renamedHeaders = true;
    }
    const prev = seen.get(name) ?? 0;
    seen.set(name, prev + 1);
    if (prev > 0) {
      renamedHeaders = true;
      return `${name}_${prev + 1}`;
    }
    return name;
  });
  if (renamedHeaders) issuesFixed.push("deduplicated_or_named_headers");

  const dataRows = parsedRows.slice(1);
  let paddedRagged = false;
  let trimmedRagged = false;
  const objects: Array<Record<string, string | number | boolean | null>> = [];
  const csvLines: string[] = [headers.map(escapeCsvCell).join(",")];

  for (const r of dataRows) {
    const normalizedRow: string[] = [];
    if (r.length < headers.length) paddedRagged = true;
    if (r.length > headers.length) trimmedRagged = true;
    const obj: Record<string, string | number | boolean | null> = {};
    for (let c = 0; c < headers.length; c++) {
      const val = c < r.length ? r[c] : "";
      normalizedRow.push(val);
      obj[headers[c]] = coerceTypes ? coerceValue(val) : val;
    }
    objects.push(obj);
    csvLines.push(normalizedRow.map(escapeCsvCell).join(","));
  }

  if (paddedRagged) issuesFixed.push("padded_short_rows");
  if (trimmedRagged) issuesFixed.push("trimmed_extra_columns");

  return {
    delimiter,
    headers,
    rowCount: objects.length,
    columnCount: headers.length,
    rows: objects,
    normalizedCsv: csvLines.join("\n"),
    issuesFixed,
  };
}
