import fs from "node:fs";
import path from "node:path";
import { writeJsonlAtomic } from "../fs/jsonl.js";
import type { Paths } from "../fs/paths.js";
import { StateStore } from "../fs/state.js";
import { parseManifest, type ManifestParseResult } from "../manifest/parse.js";
import type { AuthorRow } from "../state/models.js";
import { writeCsv } from "../util/csv.js";
import { say } from "../util/log.js";export interface ManifestOptions {
  file: string;
  sheet?: string;
  headerRow?: number;
}

/**
 * Parse the manifest workbook and persist authors into state.
 * authors.jsonl is authoritative from the manifest, so it is rewritten
 * atomically (unlike provider data, which is append-only).
 */
export async function runManifest(paths: Paths, store: StateStore, opts: ManifestOptions): Promise<ManifestParseResult> {
  const result = await parseManifest(opts);

  const existing = new Map<string, AuthorRow>();
  for (const row of store.replay<AuthorRow>("authors.jsonl").rows) {
    existing.set(row.author_key, row);
  }

  const now = new Date().toISOString();
  const rows: AuthorRow[] = result.authors.map((m) => {
    const prev = existing.get(m.author_key);
    return {
      author_id: prev?.author_id ?? store.nextId("author"),
      author_key: m.author_key,
      display_name: m.display_name,
      orcid: m.orcid,
      scopus_author_id: m.scopus_author_id,
      fakultas: m.fakultas,
      status_jabatan: m.status_jabatan,
      manifest_no: m.manifest_no,
      source_row: m.source_row,
      created_at: prev?.created_at ?? now,
    };
  });
  writeJsonlAtomic(paths.stateFile("authors.jsonl"), rows);

  const reportFile = paths.outFile("csv", "manifest_report.csv");
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  writeCsv(reportFile, result.report as unknown as Record<string, unknown>[], {
    columns: ["row_number", "author_key", "orcid", "scopus_author_id", "status", "message"],
  });

  say(`manifest: sheet="${result.sheet}" headerRow=${result.headerRow}`);
  say(
    `authors: ${result.stats.valid} valid, ${result.stats.skipped} skipped, ` +
      `${result.stats.invalid} invalid, ${result.stats.conflict} conflict`
  );
  say(`state:   ${paths.stateFile("authors.jsonl")}`);
  say(`report:  ${paths.outFile("csv", "manifest_report.csv")}`);
  return result;
}
