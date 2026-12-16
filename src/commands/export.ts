import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import type { Paths } from "../fs/paths.js";
import { StateStore } from "../fs/state.js";
import { replayJsonl } from "../fs/jsonl.js";
import { writeCsv } from "../util/csv.js";
import { say } from "../util/log.js";
import type {
  AuthorRow,
  CountRow,
  IdentifierRow,
  MentionRow,
  ProviderRecordRow,
  WorkAuthorRow,
  WorkRow,
} from "../state/models.js";
import { loadState, type StateData } from "./loadState.js";
import { buildCoverage } from "./coverageRows.js";

export interface ExportOptions {
  format: string; // csv, xlsx (comma separated)
  out?: string; // override output root (default paths.out)
  bom: boolean;
}

// ---- fixed column orders (spec §11) ---------------------------------------

const COLUMNS = {
  works: [
    "work_id", "doi", "pmid", "scopus_eid", "title", "journal", "year", "type",
    "plumx_artifact_id", "altmetric_id", "dimensions_id", "author_keys", "updated_at",
  ],
  authors: [
    "author_id", "author_key", "display_name", "orcid", "scopus_author_id",
    "fakultas", "status_jabatan", "manifest_no", "source_row", "notes",
  ],
  work_authors: ["work_id", "author_id", "author_key", "position"],
  mentions: [
    "mention_id", "provider", "work_id", "doi", "work_title", "author_keys",
    "source_type", "source_subtype", "outlet", "outlet_domain", "title", "url",
    "url_canonical", "posted_at", "snippet", "fetched_at",
  ],
  mentions_by_author: [
    "mention_id", "provider", "author_key", "author_name", "fakultas", "orcid",
    "work_id", "doi", "work_title", "source_type", "source_subtype", "outlet",
    "outlet_domain", "title", "url", "posted_at",
  ],
  counts: [
    "count_id", "provider", "work_id", "doi", "author_keys", "category", "metric",
    "source_name", "source_uri", "value", "as_of", "fetched_at",
  ],
  counts_by_author: [
    "count_id", "provider", "author_key", "fakultas", "work_id", "doi", "category",
    "metric", "value", "as_of",
  ],
  provider_records: [
    "record_id", "provider", "work_id", "doi", "matched_id_type", "matched_id_value",
    "provider_record_id", "coverage_tier", "as_of", "http_status", "fetched_at",
  ],
  coverage: [
    "work_id", "doi", "title", "author_keys", "has_doi", "has_pmid",
    "plumx_tier", "plumx_groups", "plumx_mentions",
    "altmetric_tier", "altmetric_mentions",
    "dimensions_tier", "total_mentions", "last_fetched",
  ],
  runs: [
    "run_id", "provider", "author_key", "started_at", "finished_at", "status",
    "requests", "errors", "notes",
  ],
  manifest_report: ["row_number", "author_key", "orcid", "scopus_author_id", "status", "message"],
} as const;

type Table = keyof typeof COLUMNS;

interface WorkIds {
  doi: string | null;
  pmid: string | null;
  scopus_eid: string | null;
  altmetric_id: string | null;
  dimensions_id: string | null;
}

const XLSX_SHEET_MAP: Array<{ sheet: string; table: Table }> = [
  { sheet: "Coverage", table: "coverage" },
  { sheet: "Works", table: "works" },
  { sheet: "Authors", table: "authors" },
  { sheet: "Mentions", table: "mentions" },
  { sheet: "MentionsByAuthor", table: "mentions_by_author" },
  { sheet: "Counts", table: "counts" },
  { sheet: "CountsByAuthor", table: "counts_by_author" },
  { sheet: "ProviderRecords", table: "provider_records" },
  { sheet: "Runs", table: "runs" },
];

const SNIPPET_LIMIT = 32_000; // Excel cell limit is 32,767; keep headroom for "…"

export async function runExport(paths: Paths, store: StateStore, opts: ExportOptions): Promise<void> {
  const state = loadState(paths);
  const outRoot = opts.out ? path.resolve(opts.out) : paths.out;
  const csvDir = path.join(outRoot, "csv");
  const xlsxDir = path.join(outRoot, "xlsx");
  const formats = opts.format.split(",").map((s) => s.trim()).filter(Boolean);
  for (const f of formats) {
    if (f !== "csv" && f !== "xlsx") throw new Error(`unknown format "${f}" (expected csv | xlsx)`);
  }

  const tables = buildTables(state);

  // ---- CSV ----
  if (formats.includes("csv")) {
    for (const table of Object.keys(COLUMNS) as Table[]) {
      writeCsv(path.join(csvDir, `${table}.csv`), tables[table], {
        bom: opts.bom,
        columns: [...COLUMNS[table]],
      });
    }
    writeCsvReadme(csvDir);
    say(`csv:  ${Object.keys(COLUMNS).length} tables -> ${csvDir}`);
  }

  // ---- XLSX ----
  if (formats.includes("xlsx")) {
    const file = path.join(xlsxDir, "harvest.xlsx");
    await writeXlsx(file, tables);
    say(`xlsx: ${file}`);
  }

  say("");
  say(
    `export: ${tables.works.length} works, ${tables.mentions.length} mentions, ` +
      `${tables.mentions_by_author.length} mentions_by_author, ` +
      `${tables.counts.length} counts, ${tables.counts_by_author.length} counts_by_author`
  );
}

// ---- table builders ---------------------------------------------------------

function buildTables(state: StateData): Record<Table, Record<string, unknown>[]> {
  const { works, identifiers, authors, workAuthors, mentions, counts, providerRecords, runs, manifestReport } = state;

  // identifiers by work (latest wins per scheme)
  const idsByWork = new Map<number, IdentifierRow[]>();
  for (const id of identifiers) {
    const list = idsByWork.get(id.work_id) ?? [];
    list.push(id);
    idsByWork.set(id.work_id, list);
  }
  const idOf = (workId: number, scheme: string): string | null =>
    idsByWork.get(workId)?.find((i) => i.scheme === scheme)?.value ?? null;
  const workIds = (workId: number): WorkIds => ({
    doi: idOf(workId, "doi"),
    pmid: idOf(workId, "pmid"),
    scopus_eid: idOf(workId, "scopus_eid"),
    altmetric_id: idOf(workId, "altmetric_id"),
    dimensions_id: idOf(workId, "dimensions_id"),
  });

  // work -> author keys / author rows
  const linksByWork = new Map<number, WorkAuthorRow[]>();
  for (const l of workAuthors) {
    const list = linksByWork.get(l.work_id) ?? [];
    list.push(l);
    linksByWork.set(l.work_id, list);
  }
  const authorsByKey = new Map(authors.map((a) => [a.author_key, a]));
  const authorKeysOf = (workId: number): string[] =>
    (linksByWork.get(workId) ?? [])
      .map((l) => l.author_key)
      .filter((k, i, arr) => arr.indexOf(k) === i); // dedupe, keep order
  const authorName = (key: string): string | null => authorsByKey.get(key)?.display_name ?? null;
  const fakultasOf = (key: string): string | null => authorsByKey.get(key)?.fakultas ?? null;
  const orcidOf = (key: string): string | null => authorsByKey.get(key)?.orcid ?? null;

  const worksById = new Map(works.map((w) => [w.work_id, w]));
  const doiOf = (workId: number): string | null => workIds(workId).doi;

  const mentionsByWork = new Map<number, MentionRow[]>();
  for (const m of mentions) {
    const list = mentionsByWork.get(m.work_id) ?? [];
    list.push(m);
    mentionsByWork.set(m.work_id, list);
  }
  const countsByWork = new Map<number, CountRow[]>();
  for (const c of counts) {
    const list = countsByWork.get(c.work_id) ?? [];
    list.push(c);
    countsByWork.set(c.work_id, list);
  }

  const worksTable = works.map((w: WorkRow) => {
    const ids = workIds(w.work_id);
    return {
      work_id: w.work_id,
      doi: ids.doi,
      pmid: ids.pmid,
      scopus_eid: ids.scopus_eid,
      title: w.title,
      journal: w.journal,
      year: w.year,
      type: w.type,
      plumx_artifact_id: providerRecordId(providerRecords, w.work_id, "plumx"),
      altmetric_id: ids.altmetric_id,
      dimensions_id: ids.dimensions_id,
      author_keys: authorKeysOf(w.work_id).join(";"),
      updated_at: w.updated_at,
    };
  });

  const authorsTable: Record<string, unknown>[] = authors.map((a: AuthorRow) => ({
    author_id: a.author_id,
    author_key: a.author_key,
    display_name: a.display_name,
    orcid: a.orcid,
    scopus_author_id: a.scopus_author_id,
    fakultas: a.fakultas,
    status_jabatan: a.status_jabatan,
    manifest_no: a.manifest_no,
    source_row: a.source_row,
    notes: null,
  }));

  const workAuthorsTable = workAuthors.map((l) => ({
    work_id: l.work_id,
    author_id: l.author_id,
    author_key: l.author_key,
    position: l.position,
  }));

  const mentionsTable = mentions.map((m: MentionRow) => ({
    mention_id: m.mention_id,
    provider: m.provider,
    work_id: m.work_id,
    doi: doiOf(m.work_id),
    work_title: worksById.get(m.work_id)?.title ?? null,
    author_keys: authorKeysOf(m.work_id).join(";"),
    source_type: m.source_type,
    source_subtype: m.source_subtype,
    outlet: m.outlet,
    outlet_domain: m.outlet_domain,
    title: m.title,
    url: m.url,
    url_canonical: m.url_canonical,
    posted_at: m.posted_at,
    snippet: m.snippet,
    fetched_at: m.fetched_at,
  }));

  const mentionsByAuthor: Record<string, unknown>[] = [];
  for (const m of mentionsTable) {
    const keys = String(m.author_keys ?? "").split(";").filter(Boolean);
    for (const key of keys) {
      mentionsByAuthor.push({
        mention_id: m.mention_id,
        provider: m.provider,
        author_key: key,
        author_name: authorName(key),
        fakultas: fakultasOf(key),
        orcid: orcidOf(key),
        work_id: m.work_id,
        doi: m.doi,
        work_title: m.work_title,
        source_type: m.source_type,
        source_subtype: m.source_subtype,
        outlet: m.outlet,
        outlet_domain: m.outlet_domain,
        title: m.title,
        url: m.url,
        posted_at: m.posted_at,
      });
    }
  }

  const countsTable = counts.map((c: CountRow) => ({
    count_id: c.count_id,
    provider: c.provider,
    work_id: c.work_id,
    doi: doiOf(c.work_id),
    author_keys: authorKeysOf(c.work_id).join(";"),
    category: c.category,
    metric: c.metric,
    source_name: c.source_name,
    source_uri: c.source_uri,
    value: c.value,
    as_of: c.as_of,
    fetched_at: c.fetched_at,
  }));

  const countsByAuthor: Record<string, unknown>[] = [];
  for (const c of countsTable) {
    const keys = String(c.author_keys ?? "").split(";").filter(Boolean);
    for (const key of keys) {
      countsByAuthor.push({
        count_id: c.count_id,
        provider: c.provider,
        author_key: key,
        fakultas: fakultasOf(key),
        work_id: c.work_id,
        doi: c.doi,
        category: c.category,
        metric: c.metric,
        value: c.value,
        as_of: c.as_of,
      });
    }
  }

  const providerRecordsTable = providerRecords.map((r: ProviderRecordRow) => ({
    record_id: r.record_id,
    provider: r.provider,
    work_id: r.work_id,
    doi: doiOf(r.work_id),
    matched_id_type: r.matched_id_type,
    matched_id_value: r.matched_id_value,
    provider_record_id: r.provider_record_id,
    coverage_tier: r.coverage_tier,
    as_of: r.as_of,
    http_status: r.http_status,
    fetched_at: r.fetched_at,
  }));

  const coverageTable = buildCoverage(state).map((r) => ({ ...r }));

  const runsTable = runs.map((r) => ({ ...r }));

  return {
    works: worksTable.sort((a, b) => Number(a.work_id) - Number(b.work_id)),
    authors: authorsTable.sort((a, b) => Number(a.author_id) - Number(b.author_id)),
    work_authors: workAuthorsTable.sort(
      (a, b) => a.work_id - b.work_id || a.author_id - b.author_id || a.author_key.localeCompare(b.author_key)
    ),
    mentions: mentionsTable.sort((a, b) => Number(a.mention_id) - Number(b.mention_id)),
    mentions_by_author: mentionsByAuthor.sort(
      (a, b) => Number(a.mention_id) - Number(b.mention_id) || String(a.author_key).localeCompare(String(b.author_key))
    ),
    counts: countsTable.sort((a, b) => Number(a.count_id) - Number(b.count_id)),
    counts_by_author: countsByAuthor.sort(
      (a, b) => Number(a.count_id) - Number(b.count_id) || String(a.author_key).localeCompare(String(b.author_key))
    ),
    provider_records: providerRecordsTable.sort((a, b) => Number(a.record_id) - Number(b.record_id)),
    coverage: coverageTable.sort((a, b) => Number(a.work_id) - Number(b.work_id)),
    runs: runsTable.sort((a, b) => Number(a.run_id) - Number(b.run_id)),
    manifest_report: manifestReport as unknown as Record<string, unknown>[],
  };
}

function providerRecordId(records: ProviderRecordRow[], workId: number, provider: string): string | null {
  const rec = records
    .filter((r) => r.work_id === workId && r.provider === provider)
    .sort((a, b) => a.record_id - b.record_id)
    .at(-1);
  return rec?.provider_record_id ?? null;
}

// ---- output helpers ---------------------------------------------------------

function writeCsvReadme(csvDir: string): void {
  const lines = [
    "Altmetrics harvester export — CSV tables",
    "",
    "UTF-8 with BOM, comma-separated, LF line endings, ISO 8601 timestamps.",
    "Column order is fixed per table (documented here and enforced by the exporter).",
    "",
  ];
  for (const [table, cols] of Object.entries(COLUMNS)) {
    lines.push(`${table}.csv`);
    lines.push(`  ${cols.join(", ")}`);
    lines.push("");
  }
  fs.writeFileSync(path.join(csvDir, "README.txt"), lines.join("\n"), "utf8");
}

async function writeXlsx(
  file: string,
  tables: Record<Table, Record<string, unknown>[]>
): Promise<void> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
    filename: file,
    useSharedStrings: false,
  });

  // README sheet
  const readme = wb.addWorksheet("README");
  const readmeRows = buildReadmeRows(tables);
  for (const line of readmeRows) {
    readme.addRow([line]).commit();
  }
  readme.commit();

  for (const { sheet, table } of XLSX_SHEET_MAP) {
    const rows = tables[table];
    // Excel hard limit: 1,048,576 rows per sheet (spec §11). Split into
    // Name_2, Name_3, ... when exceeded; the README sheet notes the split.
    const MAX_DATA_ROWS = 1_048_575;
    if (rows.length <= MAX_DATA_ROWS) {
      writeSheet(wb, sheet, rows, [...COLUMNS[table]]);
    } else {
      for (let part = 0; part * MAX_DATA_ROWS < rows.length; part++) {
        const chunk = rows.slice(part * MAX_DATA_ROWS, (part + 1) * MAX_DATA_ROWS);
        const name = part === 0 ? sheet : `${sheet}_${part + 1}`;
        writeSheet(wb, name.slice(0, 31), chunk, [...COLUMNS[table]]);
      }
    }
  }

  await wb.commit();
}

function buildReadmeRows(
  tables: Record<Table, Record<string, unknown>[]>,
): string[] {
  const lines: string[] = [
    "Altmetrics harvester export",
    `Generated: ${new Date().toISOString()}`,
    "",
  ];
  for (const { sheet, table } of XLSX_SHEET_MAP) {
    lines.push(`${sheet}: ${table} table`);
  }
  lines.push("");
  lines.push("Notes:");
  lines.push("- Dates are ISO 8601 strings (not Excel date cells).");
  lines.push("- author_keys lists are semicolon-separated.");
  lines.push("- snippet cells are truncated at 32,000 chars; full text in JSONL/raw.");
  for (const { sheet, table } of XLSX_SHEET_MAP) {
    const n = tables[table].length;
    if (n > 1_048_575) {
      const parts = Math.ceil(n / 1_048_575);
      lines.push(`- ${sheet} split across ${parts} sheets (${n} rows): ${sheet}, ${sheet}_2, ...`);
    }
  }
  return lines;
}

function writeSheet(
  wb: ExcelJS.Workbook,
  sheetName: string,
  rows: Record<string, unknown>[],
  columns: string[]
): void {
  const ws = wb.addWorksheet(sheetName, {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  // Column widths must be set before any rows are committed (streaming writer).
  ws.columns = columns.map((c) => ({ width: widthFor(c, rows) }));
  const header = ws.getRow(1);
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c;
    cell.font = { bold: true };
  });
  header.commit();

  for (const row of rows) {
    ws.addRow(
      columns.map((c) => {
        const v = row[c];
        if (typeof v === "string" && v.length > SNIPPET_LIMIT) return v.slice(0, SNIPPET_LIMIT) + "…";
        return v;
      })
    ).commit();
  }
  ws.commit();
}

function widthFor(column: string, rows: Record<string, unknown>[]): number {
  if (column === "snippet" || column === "title" || column === "work_title") return 40;
  if (column === "url" || column === "url_canonical") return 50;
  if (column.endsWith("_at") || column === "as_of") return 25;
  const max = Math.max(column.length, ...rows.slice(0, 50).map((r) => String(r[column] ?? "").length));
  return Math.min(30, max + 2);
}

// re-exported for coverage command reuse
export type { Table };
export { COLUMNS };
