import fs from "node:fs";
import path from "node:path";
import type { Paths } from "../fs/paths.js";
import { StateStore } from "../fs/state.js";
import { say } from "../util/log.js";

const STATE_FILES = ["authors.jsonl", "identifiers.jsonl", "works.jsonl", "work_authors.jsonl", "discovery.jsonl", "provider_records.jsonl", "mentions.jsonl", "counts.jsonl", "jobs.jsonl", "runs.jsonl"];

/** Print state summary: counters, file line counts, keys present, last run. */
export function runStatus(paths: Paths, store: StateStore): void {
  const meta = store.meta();
  say(`project:  ${paths.root}`);
  say(`schema:   v${meta.schema_version} (created ${meta.created_at})`);
  say(`counters: ${Object.entries(meta.counters).map(([k, v]) => `${k}=${v}`).join(" ")}`);
  say("");
  say("state files:");
  for (const name of STATE_FILES) {
    const file = paths.stateFile(name);
    const n = store.count(name);
    say(`  ${name.padEnd(24)} ${String(n).padStart(7)}  ${fs.existsSync(file) ? "" : "(missing)"}`);
  }
  say("");
  say("credentials:");
  for (const [label, file] of [
    ["config.env", path.join(paths.root, "config.env")],
  ] as const) {
    say(`  ${label.padEnd(24)} ${fs.existsSync(file) ? "present" : "missing"}`);
  }
  const runsFile = paths.stateFile("runs.jsonl");
  if (fs.existsSync(runsFile)) {
    const lines = fs.readFileSync(runsFile, "utf8").trim().split("\n");
    const last = lines[lines.length - 1];
    try {
      say("");
      say("last run: " + last);
    } catch {
      /* ignore */
    }
  }
}
