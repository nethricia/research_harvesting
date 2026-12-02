import type { Paths } from "../fs/paths.js";
import { StateStore } from "../fs/state.js";
import { say } from "../util/log.js";

const PLANNED: Record<string, string> = {
  works: "Phase 2 — identity & work discovery (ORCID + Scopus)",
  enrich: "Phase 3–6 — provider harvesting (PlumX, Altmetric, Dimensions)",
  export: "Phase 7 — CSV/XLSX export from JSONL state",
  coverage: "Phase 7 — coverage report per work/provider",
  compact: "Phase 8 — state compaction",
};

export function runPlanned(paths: Paths, store: StateStore, command: string): void {
  say(`"${command}" is implemented in ${PLANNED[command] ?? "a later phase"}.`);
  say("See /home/chris/.opencode/plan/build-spec.md for the phase plan.");
}
