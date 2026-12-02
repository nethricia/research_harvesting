import fs from "node:fs";
import path from "node:path";

export interface ReplayResult<T> {
  rows: T[];
  errors: { line: number; message: string }[];
}

/**
 * Append one JSON object as a single line. Creates the parent directory if needed.
 */
export function appendJsonl(file: string, obj: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + "\n", "utf8");
}

/**
 * Read a JSONL file, returning parsed rows plus any malformed lines.
 * Blank lines are skipped silently.
 */
export function replayJsonl<T>(file: string): ReplayResult<T> {
  const result: ReplayResult<T> = { rows: [], errors: [] };
  if (!fs.existsSync(file)) return result;
  const text = fs.readFileSync(file, "utf8");
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === "") continue;
    try {
      result.rows.push(JSON.parse(line) as T);
    } catch (err) {
      result.errors.push({
        line: i + 1,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return result;
}

/**
 * Atomically write an array of rows as JSONL (write to temp, then rename).
 */
export function writeJsonlAtomic(file: string, rows: unknown[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  const body = rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length > 0 ? "\n" : "");
  fs.writeFileSync(tmp, body, "utf8");
  fs.renameSync(tmp, file);
}

/** Number of non-empty lines in a JSONL file (0 if missing). */
export function countJsonl(file: string): number {
  if (!fs.existsSync(file)) return 0;
  const text = fs.readFileSync(file, "utf8");
  let n = 0;
  for (const line of text.split("\n")) if (line.trim() !== "") n++;
  return n;
}
