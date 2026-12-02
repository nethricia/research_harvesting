import fs from "node:fs";
import { appendJsonl, replayJsonl } from "../fs/jsonl.js";
import type { Paths } from "../fs/paths.js";
import type { IdentifierRow, JobRow, ProviderRecordRow, WorkRow } from "../state/models.js";

/** Shared state access for enrichment pipelines (PlumX / Altmetric / Dimensions). */

export function loadWorksFor(paths: Paths, author?: string): WorkRow[] {
  const all = replayJsonl<WorkRow>(paths.stateFile("works.jsonl")).rows;
  if (!author || author === "all") return all;
  const links = replayJsonl<{ work_id: number; author_key: string }>(paths.stateFile("work_authors.jsonl")).rows;
  const workIds = new Set(links.filter((l) => l.author_key === author).map((l) => l.work_id));
  return all.filter((w) => workIds.has(w.work_id));
}

export function loadIdentifiersByWork(paths: Paths): Map<number, IdentifierRow[]> {
  const map = new Map<number, IdentifierRow[]>();
  for (const id of replayJsonl<IdentifierRow>(paths.stateFile("identifiers.jsonl")).rows) {
    const list = map.get(id.work_id) ?? [];
    list.push(id);
    map.set(id.work_id, list);
  }
  return map;
}

export function loadJobsFor(paths: Paths, provider: string): Map<string, JobRow> {
  const map = new Map<string, JobRow>();
  for (const j of replayJsonl<JobRow>(paths.stateFile("jobs.jsonl")).rows) {
    if (j.provider === provider) map.set(`${j.work_id}|${j.provider}|${j.scope ?? ""}`, j);
  }
  return map;
}

export function jobFresh(job: JobRow, refreshDays: number): boolean {
  if (job.status === "error") {
    if (!job.next_retry_at) return false;
    return new Date(job.next_retry_at).getTime() > Date.now();
  }
  if (job.status === "done" || job.status === "no_data" || job.status === "skipped") {
    if (job.status === "skipped") return false; // skipped jobs are retried on the next run
    return Date.now() - new Date(job.updated_at).getTime() < refreshDays * 24 * 60 * 60 * 1000;
  }
  return false;
}

export function markJob(
  paths: Paths,
  key: string,
  status: JobRow["status"],
  error: string | null,
  at: string,
  nextRetryMs = 15 * 60 * 1000
): void {
  const [workId, provider, scope] = key.split("|");
  const job: JobRow = {
    work_id: Number(workId),
    provider,
    scope: scope || null,
    status,
    attempts: 1,
    last_error: error,
    next_retry_at: status === "error" ? new Date(Date.now() + nextRetryMs).toISOString() : null,
    updated_at: at,
  };
  appendJsonl(paths.stateFile("jobs.jsonl"), job);
}

export function recordProviderRow(paths: Paths, row: ProviderRecordRow): void {
  appendJsonl(paths.stateFile("provider_records.jsonl"), row);
}

export function providerRecord(
  recordId: number,
  workId: number,
  provider: string,
  matched: { idType: string; idValue: string },
  tier: ProviderRecordRow["coverage_tier"],
  fetchedAt: string,
  extra: Partial<ProviderRecordRow> = {}
): ProviderRecordRow {
  return {
    record_id: recordId,
    work_id: workId,
    provider,
    matched_id_type: matched.idType,
    matched_id_value: matched.idValue,
    provider_record_id: null,
    title: null,
    journal: null,
    year: null,
    as_of: fetchedAt,
    coverage_tier: tier,
    http_status: null,
    fetched_at: fetchedAt,
    raw_path: null,
    ...extra,
  };
}

/** Fill empty work fields (never overrides existing metadata). */
export function backfillWork(
  paths: Paths,
  workId: number,
  patch: { title?: string | null; journal?: string | null; year?: number | null; issn?: string | null }
): void {
  const file = paths.stateFile("works.jsonl");
  if (!fs.existsSync(file)) return;
  const rows = replayJsonl<WorkRow & Record<string, unknown>>(file).rows;
  const idx = rows.findIndex((r) => r.work_id === workId);
  if (idx === -1) return;
  const row = rows[idx];
  let changed = false;
  if (patch.title && !row.title) { row.title = patch.title; changed = true; }
  if (patch.journal && !row.journal) { row.journal = patch.journal; changed = true; }
  if (patch.year != null && row.year == null) { row.year = patch.year; changed = true; }
  if (patch.issn && !("issn" in row)) { (row as Record<string, unknown>).issn = patch.issn; changed = true; }
  if (changed) {
    row.updated_at = new Date().toISOString();
    const tmp = file + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
    fs.renameSync(tmp, file);
  }
}

/** Add an identifier if not already present; returns true when appended. */
export function ensureIdentifier(
  paths: Paths,
  identifiers: IdentifierRow[],
  row: IdentifierRow
): boolean {
  const key = `${row.scheme}:${row.value}`;
  if (identifiers.some((i) => `${i.scheme}:${i.value}` === key)) return false;
  identifiers.push(row);
  appendJsonl(paths.stateFile("identifiers.jsonl"), row);
  return true;
}
