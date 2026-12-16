import fs from "node:fs";
import { replayJsonl } from "../fs/jsonl.js";
import type { Paths } from "../fs/paths.js";
import type {
  AuthorRow,
  CountRow,
  IdentifierRow,
  MentionRow,
  ProviderRecordRow,
  WorkAuthorRow,
  WorkRow,
} from "../state/models.js";

export interface RunRow {
  run_id: number;
  provider: string;
  author_key: string | null;
  started_at: string;
  finished_at: string;
  status: string;
  requests: number | null;
  errors: number;
  notes: string | null;
}

export interface ManifestReportRowExport {
  row_number: number;
  author_key: string | null;
  orcid: string | null;
  scopus_author_id: string | null;
  status: string;
  message: string;
}

export interface StateData {
  works: WorkRow[];
  identifiers: IdentifierRow[];
  authors: AuthorRow[];
  workAuthors: WorkAuthorRow[];
  mentions: MentionRow[];
  counts: CountRow[];
  providerRecords: ProviderRecordRow[];
  runs: RunRow[];
  manifestReport: ManifestReportRowExport[];
}

/**
 * Load the current JSONL state (latest line wins per primary key, mirroring
 * the replay semantics used at runtime).
 */
export function loadState(paths: Paths): StateData {
  const works = replayLatest<WorkRow>(paths.stateFile("works.jsonl"), (w) => String(w.work_id));
  const identifiers = replayLatest<IdentifierRow>(
    paths.stateFile("identifiers.jsonl"),
    (i) => `${i.scheme}:${i.value}`
  );
  const authors = replayLatest<AuthorRow>(paths.stateFile("authors.jsonl"), (a) => a.author_key);
  const workAuthors = replayLatest<WorkAuthorRow>(
    paths.stateFile("work_authors.jsonl"),
    (l) => `${l.work_id}:${l.author_id}:${l.author_key}`
  );
  const mentions = replayLatest<MentionRow>(
    paths.stateFile("mentions.jsonl"),
    (m) => `${m.provider}:${m.provider_mention_id}`
  );
  const counts = replayLatest<CountRow>(
    paths.stateFile("counts.jsonl"),
    (c) => `${c.record_id}:${c.category}:${c.metric}:${c.source_name ?? ""}`
  );
  const providerRecords = replayLatest<ProviderRecordRow>(
    paths.stateFile("provider_records.jsonl"),
    (r) => `${r.work_id}:${r.provider}`
  );
  const runs = replayLatest<RunRow>(paths.stateFile("runs.jsonl"), (r) => String(r.run_id));
  // The manifest report is written as CSV by `harvest manifest` (not JSONL state).
  const manifestReport = readManifestReport(paths.outFile("csv", "manifest_report.csv"));

  return { works, identifiers, authors, workAuthors, mentions, counts, providerRecords, runs, manifestReport };
}

/** Parse the manifest_report CSV written by `harvest manifest`; empty when absent. */
function readManifestReport(file: string): ManifestReportRowExport[] {
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const rows = parseCsv(text);
  const header = rows[0] ?? [];
  return rows.slice(1).map((r) => ({
    row_number: Number(r[header.indexOf("row_number")]) || 0,
    author_key: r[header.indexOf("author_key")] || null,
    orcid: r[header.indexOf("orcid")] || null,
    scopus_author_id: r[header.indexOf("scopus_author_id")] || null,
    status: r[header.indexOf("status")] ?? "",
    message: r[header.indexOf("message")] ?? "",
  }));
}

/** Minimal RFC-4180 CSV parser (handles quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"') { quoted = true; i++; continue; }
    if (ch === ",") { row.push(field); field = ""; i++; continue; }
    if (ch === "\r") { i++; continue; }
    if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
    field += ch; i++;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0] !== "");
}

/** Replay a JSONL file keeping only the last line per key, sorted by key insertion order (stable). */
function replayLatest<T>(file: string, keyOf: (row: T) => string): T[] {
  const { rows, errors } = replayJsonl<T>(file);
  if (errors.length > 0) {
    throw new Error(`${file}: ${errors.length} malformed line(s); fix or delete them before exporting`);
  }
  const latest = new Map<string, T>();
  for (const row of rows) latest.set(keyOf(row), row);
  return [...latest.values()];
}
