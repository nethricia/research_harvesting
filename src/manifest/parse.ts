import ExcelJS, { type CellValue, type Worksheet } from "exceljs";
import { parseOrcid, parseScopusAuthorId } from "../util/normalise.js";

export interface ManifestAuthor {
  author_key: string;
  display_name: string | null;
  orcid: string | null;
  scopus_author_id: string | null;
  fakultas: string | null;
  status_jabatan: string | null;
  manifest_no: number | null;
  source_row: number;
}

export type ManifestStatus = "valid" | "skipped" | "invalid" | "conflict";

export interface ManifestReportRow {
  row_number: number;
  author_key: string | null;
  orcid: string | null;
  scopus_author_id: string | null;
  status: ManifestStatus;
  message: string;
}

export interface ManifestParseResult {
  sheet: string;
  headerRow: number;
  dataRows: number;
  columns: Record<string, number>;
  authors: ManifestAuthor[];
  report: ManifestReportRow[];
  stats: { valid: number; skipped: number; invalid: number; conflict: number };
}

type CanonicalCol = "manifest_no" | "display_name" | "fakultas" | "status_jabatan" | "scopus_author_id" | "orcid" | "notes";

const ALIASES: Record<CanonicalCol, string[]> = {
  manifest_no: ["no.", "no", "nomor"],
  display_name: ["nama peneliti / dosen", "nama peneliti/dosen", "nama", "name", "author name", "display name", "peneliti"],
  fakultas: ["fakultas", "faculty"],
  status_jabatan: ["status jabatan", "status", "position", "posisi"],
  scopus_author_id: ["scopus id", "scopus_id", "scopusid", "scopus author id", "author id", "id scopus"],
  orcid: ["orcid id", "orcid_id", "orcid-id", "orcid", "id orcid"],
  notes: ["notes", "note", "remarks", "catatan"],
};

export interface ManifestOptions {
  file: string;
  sheet?: string;
  headerRow?: number;
}

/** Parse the author manifest workbook into canonical authors + a report. */
export async function parseManifest(opts: ManifestOptions): Promise<ManifestParseResult> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(opts.file);

  const ws = pickWorksheet(wb, opts.sheet);
  const headerRow = opts.headerRow ?? detectHeaderRow(ws);
  if (headerRow === null) {
    throw new Error(`could not detect header row in sheet "${ws.name}" (looked for a row containing "Scopus" and "ORCID"/"Nama")`);
  }

  const header = ws.getRow(headerRow);
  const headers = headerTexts(header, ws.columnCount).map(normHeader);
  const columns = mapColumns(headers);
  if (columns.scopus_author_id === undefined && columns.orcid === undefined) {
    throw new Error(`manifest has neither a Scopus ID nor an ORCID column (header row ${headerRow})`);
  }

  const authors: ManifestAuthor[] = [];
  const report: ManifestReportRow[] = [];
  const stats = { valid: 0, skipped: 0, invalid: 0, conflict: 0 };
  const seenScopus = new Map<string, number>();
  const seenOrcid = new Map<string, number>();

  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const raw = readRow(row, columns, headers);

    const hasName = (raw.display_name ?? "").trim() !== "";
    if (!hasName && !raw.orcid && !raw.scopus_author_id) continue; // blank row: ignore silently

    const orcid = raw.orcid ? parseOrcid(raw.orcid) : null;
    const scopus = raw.scopus_author_id ? parseScopusAuthorId(raw.scopus_author_id) : null;

    const base = {
      row_number: r,
      orcid: orcid?.value ?? null,
      scopus_author_id: scopus,
    };

    if (orcid && !orcid.ok) {
      stats.invalid++;
      report.push({ ...base, author_key: null, status: "invalid", message: `ORCID ${orcid.error}: "${raw.orcid}"` });
      continue;
    }
    if (!orcid?.value && !scopus) {
      stats.skipped++;
      report.push({ ...base, author_key: null, status: "skipped", message: "no Scopus ID and no ORCID" });
      continue;
    }

    const duplicate =
      (scopus && seenScopus.get(scopus)) ?? (orcid?.value ? seenOrcid.get(orcid.value) : undefined);
    if (duplicate !== undefined) {
      stats.conflict++;
      report.push({
        ...base,
        author_key: null,
        status: "conflict",
        message: `duplicate of manifest row ${duplicate}`,
      });
      continue;
    }

    const author: ManifestAuthor = {
      author_key: scopus ? `scopus_${scopus}` : `orcid_${orcid?.value}`,
      display_name: (raw.display_name ?? "").trim() || null,
      orcid: orcid?.value ?? null,
      scopus_author_id: scopus,
      fakultas: (raw.fakultas ?? "").trim() || null,
      status_jabatan: (raw.status_jabatan ?? "").trim() || null,
      manifest_no: raw.manifest_no ?? null,
      source_row: r,
    };
    authors.push(author);
    if (scopus) seenScopus.set(scopus, r);
    if (orcid?.value) seenOrcid.set(orcid.value, r);
    stats.valid++;
    report.push({ ...base, author_key: author.author_key, status: "valid", message: "" });
  }

  return {
    sheet: ws.name,
    headerRow,
    dataRows: authors.length,
    columns,
    authors,
    report,
    stats,
  };
}

// ---- helpers --------------------------------------------------------------

function pickWorksheet(wb: ExcelJS.Workbook, sheetName?: string): Worksheet {
  if (sheetName) {
    const ws = wb.worksheets.find((w) => w.name.trim().toLowerCase() === sheetName.trim().toLowerCase());
    if (!ws) throw new Error(`sheet "${sheetName}" not found (available: ${wb.worksheets.map((w) => w.name).join(", ")})`);
    return ws;
  }
  if (wb.worksheets.length === 0) throw new Error("workbook has no sheets");
  return wb.worksheets[0];
}

/** Scan the first 10 rows for a row containing "scopus" and ("orcid" or "nama"). */
function detectHeaderRow(ws: Worksheet): number | null {
  const limit = Math.min(10, ws.rowCount);
  for (let r = 1; r <= limit; r++) {
    const cells = headerTexts(ws.getRow(r), ws.columnCount);
    const joined = cells.join(" ").toLowerCase();
    if (joined.includes("scopus") && (joined.includes("orcid") || joined.includes("nama"))) {
      return r;
    }
  }
  return null;
}

function normHeader(v: string): string {
  return v.toLowerCase().replace(/\s+/g, " ").replace(/:$/, "").trim();
}

function mapColumns(headers: string[]): Record<CanonicalCol, number> {
  const map: Partial<Record<CanonicalCol, number>> = {};
  for (let c = 1; c <= headers.length; c++) {
    const text = headers[c - 1] ?? "";
    if (!text) continue;
    const isLink = text.includes("profil") || text.includes("link");
    for (const [canon, aliases] of Object.entries(ALIASES) as Array<[CanonicalCol, string[]]>) {
      if (map[canon] !== undefined) continue;
      // "Link Profil Scopus" mentions Scopus but is not the ID column
      if (canon === "scopus_author_id" && isLink) continue;
      if (aliases.includes(text)) map[canon] = c;
    }
  }
  return map as Record<CanonicalCol, number>;
}

function headerTexts(row: ExcelJS.Row, columnCount: number): string[] {
  const out: string[] = [];
  for (let c = 1; c <= columnCount; c++) out.push(cellText(row.getCell(c).value));
  return out;
}

interface RawRow {
  manifest_no?: number;
  display_name?: string;
  fakultas?: string;
  status_jabatan?: string;
  scopus_author_id?: string;
  orcid?: string;
  notes?: string;
}

function readRow(row: ExcelJS.Row, columns: Record<CanonicalCol, number>, headers: string[]): RawRow {
  const out: RawRow = {};
  const get = (col?: number): string => (col === undefined ? "" : cellText(row.getCell(col).value));
  const num = (col?: number): number | undefined => {
    if (col === undefined) return undefined;
    const v = row.getCell(col).value;
    const text = cellText(v);
    if (text === "") return undefined;
    const n = Number(text);
    return Number.isFinite(n) ? n : undefined;
  };
  out.manifest_no = num(columns.manifest_no);
  out.display_name = get(columns.display_name);
  out.fakultas = get(columns.fakultas);
  out.status_jabatan = get(columns.status_jabatan);
  out.scopus_author_id = get(columns.scopus_author_id) || undefined;
  out.orcid = get(columns.orcid) || undefined;
  out.notes = get(columns.notes) || undefined;

  // Fallback: extract the Scopus ID from a "Link Profil Scopus"-style column
  // when the ID column itself is empty.
  if (!out.scopus_author_id) {
    for (let c = 1; c <= headers.length; c++) {
      const h = headers[c - 1] ?? "";
      if (h.includes("scopus") && (h.includes("profil") || h.includes("link"))) {
        const m = /(\d{9,11})/.exec(cellText(row.getCell(c).value));
        if (m) {
          out.scopus_author_id = m[1];
          break;
        }
      }
    }
  }
  return out;
}

/** Flatten any ExcelJS cell value to a plain string/number. */
function cellText(value: CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const rec = value as unknown as Record<string, unknown>;
    if (typeof rec.result === "string" || typeof rec.result === "number") return String(rec.result);
    if (typeof rec.text === "string") return rec.text;
    if (Array.isArray(rec.richText)) {
      return (rec.richText as Array<{ text?: string }>).map((t) => t.text ?? "").join("");
    }
    if (typeof rec.hyperlink === "string") return String(rec.text ?? rec.hyperlink);
    if (typeof rec.error === "string") return "";
  }
  return String(value);
}
