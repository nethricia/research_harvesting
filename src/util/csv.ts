import fs from "node:fs";
import path from "node:path";

export interface CsvOptions {
  /** Prepend a UTF-8 BOM so Excel renders non-ASCII text correctly. */
  bom?: boolean;
  columns?: string[];
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s: string;
  if (value instanceof Date) s = value.toISOString();
  else if (typeof value === "object") s = JSON.stringify(value);
  else s = String(value);
  if (s === "") return "";
  const needsQuote = /[",\r\n;]/.test(s);
  if (!needsQuote) return s;
  return '"' + s.replace(/"/g, '""') + '"';
}

export function toCsv(rows: ReadonlyArray<Record<string, unknown>>, options: CsvOptions = {}): string {
  const columns = options.columns ?? collectColumns(rows);
  const lines: string[] = [];
  lines.push(columns.map(csvEscape).join(","));
  for (const row of rows) {
    lines.push(columns.map((c) => csvEscape(row[c])).join(","));
  }
  const body = lines.join("\n") + "\n";
  return (options.bom ?? true) ? "\uFEFF" + body : body;
}

function collectColumns(rows: ReadonlyArray<Record<string, unknown>>): string[] {
  const seen = new Set<string>();
  for (const row of rows) for (const key of Object.keys(row)) seen.add(key);
  return [...seen];
}

export function writeCsv(
  file: string,
  rows: ReadonlyArray<Record<string, unknown>>,
  options: CsvOptions = {}
): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, toCsv(rows, options), "utf8");
}
