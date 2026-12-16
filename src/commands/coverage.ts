import path from "node:path";
import type { Paths } from "../fs/paths.js";
import { StateStore } from "../fs/state.js";
import { writeCsv } from "../util/csv.js";
import { say } from "../util/log.js";
import { buildCoverage, type CoverageRow } from "./coverageRows.js";
import { COLUMNS, type Table } from "./export.js";
import { loadState } from "./loadState.js";

/**
 * Phase 7: per-work coverage report (out/csv/coverage.csv).
 * Reuses the exact coverage row builder from the exporter so the two commands
 * can never drift (acceptance: coverage.csv totals reconcile with mentions.csv).
 */
export function runCoverage(paths: Paths, store: StateStore): { rows: CoverageRow[] } {
  const state = loadState(paths);
  const rows = buildCoverage(state);

  const file = path.join(paths.out, "csv", "coverage.csv");
  writeCsv(file, rows as unknown as Record<string, unknown>[], { columns: [...COLUMNS["coverage" as Table]] });

  const withMentions = rows.filter((r) => r.total_mentions > 0).length;
  say(`coverage: ${rows.length} works, ${withMentions} with mentions -> ${file}`);
  return { rows };
}
