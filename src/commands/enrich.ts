import type { Config } from "../config.js";
import type { Paths } from "../fs/paths.js";
import { StateStore } from "../fs/state.js";
import { runEnrichAltmetric } from "../pipeline/enrichAltmetric.js";
import { runEnrichDimensions } from "../pipeline/enrichDimensions.js";
import { runEnrichPlumx } from "../pipeline/enrichPlumx.js";
import { say } from "../util/log.js";

export interface EnrichOptions {
  provider: string;
  author?: string;
  resume: boolean;
  force: boolean;
  limit?: number;
}

export async function runEnrich(paths: Paths, store: StateStore, cfg: Config, opts: EnrichOptions): Promise<void> {
  switch (opts.provider) {
    case "plumx":
      await runEnrichPlumx(paths, store, cfg, opts);
      return;
    case "altmetric":
      await runEnrichAltmetric(paths, store, cfg, { author: opts.author, force: opts.force, limit: opts.limit });
      return;
    case "dimensions":
      await runEnrichDimensions(paths, store, cfg, { author: opts.author, force: opts.force });
      return;
    default:
      throw new Error(`unknown provider "${opts.provider}" (expected plumx | altmetric | dimensions)`);
  }
}
