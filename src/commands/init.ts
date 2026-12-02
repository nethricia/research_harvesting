import type { Paths } from "../fs/paths.js";
import { StateStore } from "../fs/state.js";
import { say } from "../util/log.js";

/** Create project directories and meta.json. */
export function runInit(paths: Paths, store: StateStore): void {
  const meta = store.init();
  say(`project ready: ${paths.root}`);
  say(`state:  ${paths.state}`);
  say(`raw:    ${paths.raw}`);
  say(`out:    ${paths.out}`);
  say(`logs:   ${paths.logs}`);
  say(`schema: v${meta.schema_version}, counters at ${JSON.stringify(meta.counters)}`);
}
