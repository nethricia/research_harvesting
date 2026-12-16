import fs from "node:fs";
import path from "node:path";
import type { Paths } from "../fs/paths.js";
import { replayJsonl, writeJsonlAtomic } from "../fs/jsonl.js";
import { say } from "../util/log.js";

/**
 * Phase 8: state compaction (spec §10).
 * 1. Replay all JSONL.
 * 2. Write deduped, sorted rows to data/state/compact/.
 * 3. Validate line counts and JSON parse.
 * 4. Atomic rename over data/state/.
 * 5. Archive the previous state to data/state/archive/<timestamp>/ (keep 2).
 */

const STATE_FILES = [
  "authors.jsonl",
  "identifiers.jsonl",
  "works.jsonl",
  "work_authors.jsonl",
  "discovery.jsonl",
  "provider_records.jsonl",
  "mentions.jsonl",
  "counts.jsonl",
  "jobs.jsonl",
  "runs.jsonl",
] as const;

/** Key extraction per file, mirroring the runtime replay semantics (spec §5). */
function keyFor(name: string, row: Record<string, unknown>): string {
  switch (name) {
    case "authors.jsonl": return String(row.author_key);
    case "identifiers.jsonl": return `${row.scheme}:${row.value}`;
    case "works.jsonl": return String(row.work_id);
    case "work_authors.jsonl": return `${row.work_id}:${row.author_id}:${row.author_key}`;
    case "discovery.jsonl": return String(row.author_key);
    case "provider_records.jsonl": return `${row.work_id}:${row.provider}`;
    case "mentions.jsonl": return `${row.provider}:${row.provider_mention_id}`;
    case "counts.jsonl": return `${row.record_id}:${row.category}:${row.metric}:${row.source_name ?? ""}`;
    case "jobs.jsonl": return `${row.work_id}:${row.provider}:${row.scope ?? ""}`;
    case "runs.jsonl": return String(row.run_id);
    default: return JSON.stringify(row);
  }
}

const ARCHIVE_KEEP = 2;

export function runCompact(paths: Paths): { before: Record<string, number>; after: Record<string, number> } {
  const stateDir = paths.state;
  // Staging must be a SIBLING of the state dir: the atomic swap renames the
  // whole state directory away, which would take an inner staging dir with it.
  const stagingDir = path.join(path.dirname(stateDir), `.state-compact-${process.pid}`);

  // 1+2. Replay, dedupe (last wins), sort by key.
  const before: Record<string, number> = {};
  const after: Record<string, number> = {};
  const written: Record<string, number> = {};

  fs.mkdirSync(stagingDir, { recursive: true });
  for (const name of STATE_FILES) {
    const file = path.join(stateDir, name);
    const { rows, errors } = replayJsonl<Record<string, unknown>>(file);
    if (errors.length > 0) {
      throw new Error(`${name}: ${errors.length} malformed line(s); fix or delete them before compacting`);
    }
    before[name] = rows.length;

    const latest = new Map<string, Record<string, unknown>>();
    for (const row of rows) latest.set(keyFor(name, row), row);
    const sorted = [...latest.values()].sort((a, b) => keyFor(name, a).localeCompare(keyFor(name, b)));

    const stagedFile = path.join(stagingDir, name);
    writeJsonlAtomic(stagedFile, sorted);
    written[name] = sorted.length;
  }

  // meta.json is copied verbatim.
  const metaFile = path.join(stateDir, "meta.json");
  if (fs.existsSync(metaFile)) {
    fs.copyFileSync(metaFile, path.join(stagingDir, "meta.json"));
  }

  // 3. Validate: staged files parse and counts match the dedup map sizes.
  for (const name of STATE_FILES) {
    const stagedFile = path.join(stagingDir, name);
    const { rows, errors } = replayJsonl<Record<string, unknown>>(stagedFile);
    if (errors.length > 0 || rows.length !== written[name]) {
      throw new Error(`compaction validation failed for ${name} (parsed=${rows.length}, expected=${written[name]}, errors=${errors.length})`);
    }
  }

  // 4. Atomic swap. The archive lives inside the state dir, so the old state
  // is moved to a sibling temp dir first, staging takes over, then the old
  // state is filed under the new state/archive/ (keeping ARCHIVE_KEEP copies).
  const parentDir = path.dirname(stateDir);
  const oldDir = path.join(parentDir, `.state-old-${process.pid}`);
  // Preserve previous archives: they live inside the state dir, so move them to
  // a sibling before the swap and restore them into the new state afterwards.
  const prevArchiveDir = path.join(stateDir, "archive");
  const keptArchiveDir = path.join(parentDir, `.state-archive-${process.pid}`);
  const hasPrevArchive = fs.existsSync(prevArchiveDir);
  if (hasPrevArchive) fs.renameSync(prevArchiveDir, keptArchiveDir);
  fs.renameSync(stateDir, oldDir);
  fs.renameSync(stagingDir, stateDir);

  const archiveDir = path.join(stateDir, "archive");
  if (hasPrevArchive) fs.renameSync(keptArchiveDir, archiveDir);
  else fs.mkdirSync(archiveDir, { recursive: true });
  // Collision-proof stamp: rapid successive compacts can land in the same ms.
  let stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let archivePath = path.join(archiveDir, stamp);
  let n = 1;
  while (fs.existsSync(archivePath)) {
    stamp = `${stamp}-${n++}`;
    archivePath = path.join(archiveDir, stamp);
  }
  fs.renameSync(oldDir, archivePath);
  // Remove meta.json/.lock from the archive copy — only the JSONL state matters.
  for (const extra of ["meta.json", ".lock"]) {
    const f = path.join(archivePath, extra);
    if (fs.existsSync(f)) fs.rmSync(f);
  }
  pruneArchive(archiveDir, ARCHIVE_KEEP);

  for (const name of STATE_FILES) {
    before[name] = before[name] ?? 0;
    after[name] = written[name] ?? 0;
  }

  const totalBefore = Object.values(before).reduce((a, b) => a + b, 0);
  const totalAfter = Object.values(after).reduce((a, b) => a + b, 0);
  say(`compact: ${totalBefore} rows -> ${totalAfter} rows (archived to ${path.relative(paths.root, archivePath)})`);
  for (const name of STATE_FILES) {
    if (before[name] !== after[name]) {
      say(`  ${name.padEnd(24)} ${before[name]} -> ${after[name]}`);
    }
  }
  return { before, after };
}

function pruneArchive(archiveDir: string, keep: number): void {
  const entries = fs.readdirSync(archiveDir).sort().reverse();
  for (const dir of entries.slice(keep)) {
    fs.rmSync(path.join(archiveDir, dir), { recursive: true, force: true });
  }
}
