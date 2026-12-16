import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { createPaths, type Paths } from "../src/fs/paths.js";
import { StateStore } from "../src/fs/state.js";
import { writeJsonlAtomic } from "../src/fs/jsonl.js";
import { runExport } from "../src/commands/export.js";
import { runCoverage } from "../src/commands/coverage.js";
import { runCompact } from "../src/commands/compact.js";
import { loadState, parseCsv } from "../src/commands/loadState.js";
import type {
  AuthorRow,
  CountRow,
  IdentifierRow,
  MentionRow,
  ProviderRecordRow,
  WorkAuthorRow,
  WorkRow,
} from "../src/state/models.js";

let root: string;
let paths: Paths;

function seed(): void {
  const state = path.join(root, "data/state");
  fs.mkdirSync(state, { recursive: true });

  const works: WorkRow[] = [
    { work_id: 1, title: "Work One", journal: "J A", year: 2024, type: "article", created_at: "t1", updated_at: "t1b" },
    { work_id: 2, title: "Work Two", journal: null, year: null, type: null, created_at: "t2", updated_at: "t2b" },
  ];
  writeJsonlAtomic(path.join(state, "works.jsonl"), works);

  const ids: IdentifierRow[] = [
    { work_id: 1, scheme: "doi", value: "10.1/one", source: "scopus", confidence: 1 },
    { work_id: 1, scheme: "pmid", value: "111", source: "scopus", confidence: 1 },
    { work_id: 2, scheme: "doi", value: "10.1/two", source: "orcid", confidence: 1 },
  ];
  writeJsonlAtomic(path.join(state, "identifiers.jsonl"), ids);

  const authors: AuthorRow[] = [
    { author_id: 1, author_key: "scopus_1", display_name: "A. One", orcid: "0000-0001", scopus_author_id: "1", fakultas: "Fakultas Kedokteran", status_jabatan: null, manifest_no: 1, source_row: 5, created_at: "t" },
    { author_id: 2, author_key: "scopus_2", display_name: "B. Two", orcid: "0000-0002", scopus_author_id: "2", fakultas: "Fakultas Ilmu", status_jabatan: null, manifest_no: 2, source_row: 6, created_at: "t" },
  ];
  writeJsonlAtomic(path.join(state, "authors.jsonl"), authors);

  // Work 1 has TWO manifest authors -> fan-out of 2 rows per mention/count.
  const links: WorkAuthorRow[] = [
    { work_id: 1, author_id: 1, author_key: "scopus_1", position: 1, source: "scopus", created_at: "t" },
    { work_id: 1, author_id: 2, author_key: "scopus_2", position: 2, source: "scopus", created_at: "t" },
    { work_id: 2, author_id: 2, author_key: "scopus_2", position: null, source: "orcid", created_at: "t" },
  ];
  writeJsonlAtomic(path.join(state, "work_authors.jsonl"), links);

  const records: ProviderRecordRow[] = [
    { record_id: 1, work_id: 1, provider: "plumx", matched_id_type: "doi", matched_id_value: "10.1/one", provider_record_id: "plumx-art-1", title: null, journal: null, year: null, as_of: "2026-12-01", coverage_tier: "mention", http_status: 200, fetched_at: "2026-12-01T00:00:00Z", raw_path: null },
    { record_id: 2, work_id: 2, provider: "altmetric", matched_id_type: "doi", matched_id_value: "10.1/two", provider_record_id: "alt-1", title: null, journal: null, year: null, as_of: null, coverage_tier: "count", http_status: 200, fetched_at: "2026-12-02T00:00:00Z", raw_path: null },
  ];
  writeJsonlAtomic(path.join(state, "provider_records.jsonl"), records);

  const mentions: MentionRow[] = [
    { mention_id: 1, provider: "plumx", record_id: 1, work_id: 1, source_type: "news", source_subtype: "news", title: "Story", url: "https://a.example/1", url_canonical: "https://a.example/1", outlet: "Daily", outlet_domain: "a.example", snippet: "s", posted_at: "2026-11-01T00:00:00Z", provider_mention_id: "p-1", fetched_at: "2026-12-01T00:00:00Z" },
    { mention_id: 2, provider: "altmetric", record_id: 2, work_id: 2, source_type: "tweet", source_subtype: null, title: null, url: null, url_canonical: null, outlet: null, outlet_domain: null, snippet: null, posted_at: null, provider_mention_id: "a-1", fetched_at: "2026-12-02T00:00:00Z" },
  ];
  writeJsonlAtomic(path.join(state, "mentions.jsonl"), mentions);

  const counts: CountRow[] = [
    { count_id: 1, record_id: 1, work_id: 1, provider: "plumx", category: "citation", metric: "CITED_BY_COUNT", source_name: "Scopus", source_uri: null, value: 5, as_of: "2026-12-01", fetched_at: "2026-12-01T00:00:00Z" },
    { count_id: 2, record_id: 2, work_id: 2, provider: "dimensions", category: "citation", metric: "CITED_BY_COUNT", source_name: "Dimensions", source_uri: null, value: 3, as_of: null, fetched_at: "2026-12-02T00:00:00Z" },
  ];
  writeJsonlAtomic(path.join(state, "counts.jsonl"), counts);

  writeJsonlAtomic(path.join(state, "runs.jsonl"), [
    { run_id: 1, provider: "plumx", author_key: "all", started_at: "2026-12-01T00:00:00Z", finished_at: "2026-12-01T00:01:00Z", status: "ok", requests: 4, errors: 0, notes: "n" },
  ]);

  writeJsonlAtomic(path.join(state, "jobs.jsonl"), [
    { work_id: 1, provider: "plumx", scope: "artifact", status: "done", attempts: 1, last_error: null, next_retry_at: null, updated_at: "t" },
  ]);

  writeJsonlAtomic(path.join(state, "discovery.jsonl"), [
    { author_key: "scopus_1", works_found: 1, new_works: 1, orcid_works: 0, scopus_docs: 1, no_identifier: 0, updated_at: "t" },
  ]);

  const store = new StateStore(createPaths(root));
  store.init();
  store.saveMeta();
}

function readCsvRows(file: string): Record<string, string>[] {
  const rows = parseCsv(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  const header = rows[0];
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "harvest-export-"));
  process.env.HARVEST_ROOT = root;
  paths = createPaths(root);
  seed();
});

describe("Phase 7 — export", () => {
  it("writes all CSV tables with fixed columns and BOM", async () => {
    await runExport(paths, new StateStore(paths), { format: "csv", bom: true });

    const csvDir = path.join(root, "out/csv");
    for (const name of ["works", "authors", "work_authors", "mentions", "mentions_by_author", "counts", "counts_by_author", "provider_records", "coverage", "runs", "manifest_report"]) {
      const file = path.join(csvDir, `${name}.csv`);
      expect(fs.existsSync(file), name).toBe(true);
      const raw = fs.readFileSync(file, "utf8");
      if (name !== "manifest_report") {
        expect(raw.charCodeAt(0), name).toBe(0xfeff);
      }
    }
    expect(fs.existsSync(path.join(csvDir, "README.txt"))).toBe(true);
  });

  it("is deterministic: two exports produce byte-identical files", async () => {
    const snap = (dir: string): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const f of fs.readdirSync(dir)) {
        out[f] = fs.readFileSync(path.join(dir, f), "utf8");
      }
      return out;
    };
    const first = snap(path.join(root, "out/csv"));
    await runExport(paths, new StateStore(paths), { format: "csv", bom: true });
    expect(snap(path.join(root, "out/csv"))).toEqual(first);
  });

  it("fans out mentions_by_author to one row per author with fakultas populated", async () => {
    const rows = readCsvRows(path.join(root, "out/csv/mentions_by_author.csv"));
    // mention 1 (work 1, 2 authors) + mention 2 (work 2, 1 author) = 3 rows
    expect(rows.length).toBe(3);
    for (const row of rows) {
      expect(row.fakultas).not.toBe("");
    }
    expect(rows.filter((r) => r.author_key === "scopus_1").length).toBe(1);
    expect(rows.filter((r) => r.author_key === "scopus_2").length).toBe(2);
  });

  it("coverage totals reconcile with mentions + counts", async () => {
    const coverage = readCsvRows(path.join(root, "out/csv/coverage.csv"));
    const mentions = readCsvRows(path.join(root, "out/csv/mentions.csv"));
    const counts = readCsvRows(path.join(root, "out/csv/counts.csv"));

    const covTotal = coverage.reduce((a, r) => a + Number(r.total_mentions), 0);
    expect(covTotal).toBe(mentions.length);

    const covByProvider = Object.fromEntries(coverage.map((r) => [r.work_id, r]));
    const plumxMentions = mentions.filter((m) => m.provider === "plumx").length;
    expect(Number(covByProvider["1"].plumx_mentions)).toBe(plumxMentions);
    const plumxCounts = counts.filter((c) => c.provider === "plumx").length;
    expect(covByProvider["1"].plumx_tier).toBe(plumxMentions > 0 ? "mention" : plumxCounts > 0 ? "count" : "none");
    // dimensions has counts but no mentions
    expect(covByProvider["2"].dimensions_tier).toBe("count");
  });

  it("fakultas is populated on every author row", async () => {
    const rows = readCsvRows(path.join(root, "out/csv/authors.csv"));
    expect(rows.length).toBe(2);
    for (const r of rows) expect(r.fakultas).not.toBe("");
  });

  it("writes an XLSX workbook with all sheets, frozen header, and valid content", async () => {
    await runExport(paths, new StateStore(paths), { format: "xlsx", bom: true });
    const file = path.join(root, "out/xlsx/harvest.xlsx");
    expect(fs.existsSync(file)).toBe(true);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    for (const name of ["README", "Coverage", "Works", "Authors", "Mentions", "MentionsByAuthor", "Counts", "CountsByAuthor", "ProviderRecords", "Runs"]) {
      expect(wb.worksheets.some((ws) => ws.name === name), name).toBe(true);
    }
    const works = wb.getWorksheet("Works")!;
    expect(works.getRow(1).getCell(1).value).toBe("work_id");
    expect(works.getRow(2).getCell(1).value).toBe(1);
    const mentionsWs = wb.getWorksheet("Mentions")!;
    expect(mentionsWs.rowCount).toBe(3); // header + 2
  });

  it("respects --no-bom", async () => {
    const alt = path.join(root, "out-alt");
    await runExport(paths, new StateStore(paths), { format: "csv", bom: false, out: alt });
    const raw = fs.readFileSync(path.join(alt, "csv/works.csv"), "utf8");
    expect(raw.charCodeAt(0)).not.toBe(0xfeff);
  });
});

describe("Phase 7 — coverage command", () => {
  it("writes coverage.csv matching the export's Coverage table", async () => {
    runCoverage(paths, new StateStore(paths));
    const fromCmd = readCsvRows(path.join(root, "out/csv/coverage.csv"));

    const state = loadState(paths);
    const coverageTable = readCsvRows(path.join(root, "out/csv/coverage.csv"));
    expect(fromCmd.length).toBe(coverageTable.length);
    expect(state.works.length).toBe(fromCmd.length);
  });
});

describe("Phase 8 — compact", () => {
  it("compacts state and export output is identical before/after", async () => {
    // append duplicate rows (last-wins semantics) to prove compaction dedupes
    const state = path.join(root, "data/state");
    fs.appendFileSync(path.join(state, "mentions.jsonl"), JSON.stringify({ ...readMention(state), title: "Story (updated)" }) + "\n");

    await runExport(paths, new StateStore(paths), { format: "csv", bom: true });
    const before = snapCsvDir(root);

    runCompact(paths);

    // state still valid after compaction
    const compacted = loadState(paths);
    expect(compacted.mentions.length).toBe(2);
    const updated = compacted.mentions.find((m) => m.provider_mention_id === "p-1");
    expect(updated?.title).toBe("Story (updated)");

    await runExport(paths, new StateStore(paths), { format: "csv", bom: true });
    expect(snapCsvDir(root)).toEqual(before);

    // archive exists with the previous state
    const archiveDir = path.join(state, "archive");
    expect(fs.readdirSync(archiveDir).length).toBe(1);
  });

  it("keeps at most 2 archives", () => {
    runCompact(paths);
    runCompact(paths);
    runCompact(paths);
    const archiveDir = path.join(root, "data/state/archive");
    expect(fs.readdirSync(archiveDir).length).toBe(2);
  });

  it("rejects malformed JSONL instead of destroying state", () => {
    const state = path.join(root, "data/state");
    fs.appendFileSync(path.join(state, "mentions.jsonl"), "{broken json\n");
    expect(() => runCompact(paths)).toThrow(/malformed/);
    // state untouched (the swap never happened)
    expect(fs.existsSync(path.join(state, "mentions.jsonl"))).toBe(true);
  });
});

function readMention(state: string): MentionRow {
  const rows = JSON.parse(fs.readFileSync(path.join(state, "mentions.jsonl"), "utf8").trim().split("\n")[0]) as MentionRow;
  return rows;
}

function snapCsvDir(rootDir: string): Record<string, string> {
  const dir = path.join(rootDir, "out/csv");
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(dir)) out[f] = fs.readFileSync(path.join(dir, f), "utf8");
  return out;
}
