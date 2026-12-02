import fs from "node:fs";
import path from "node:path";
import type { HttpResult } from "../http/client.js";
import type { Paths } from "../fs/paths.js";

export interface SaveRawOptions {
  provider: string;
  /** Scoping key, normally work_id. Non-work payloads (e.g. DSL batches) use their own key. */
  scope: string;
  name: string; // logical name, e.g. "artifact", "evidence-news"
  result: HttpResult;
  keep: number;
}

/**
 * Archive a raw provider response under data/raw/<provider>/<scope>/<name>-<ts>.json,
 * pruning older files with the same <name> prefix beyond `keep`.
 * Returns the path relative to data/raw/, or null when the body is empty.
 */
export function saveRaw(paths: Paths, opts: SaveRawOptions): string | null {
  if (!opts.result.text) return null;
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const safeName = opts.name.replace(/[^a-z0-9_-]/gi, "_");
  const dir = path.join(paths.raw, opts.provider, opts.scope);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${safeName}-${ts}.json`);
  const body = { request: { provider: opts.provider, scope: opts.scope, name: opts.name, url: opts.result.url, fetched_at: new Date().toISOString() }, status: opts.result.status, raw: safeJson(opts.result.text) };
  fs.writeFileSync(file, JSON.stringify(body, null, 2), "utf8");
  pruneOld(dir, safeName, opts.keep);
  return path.relative(paths.raw, file);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text.slice(0, 20_000);
  }
}

function pruneOld(dir: string, prefix: string, keep: number): void {
  if (keep <= 0) return;
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(prefix + "-") && f.endsWith(".json"))
    .sort()
    .reverse(); // newest first (ISO ts sorts lexicographically)
  for (const old of files.slice(keep)) {
    try {
      fs.rmSync(path.join(dir, old));
    } catch {
      /* best-effort */
    }
  }
}
