import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Paths } from "./paths.js";
import { appendJsonl, countJsonl, replayJsonl, writeJsonlAtomic } from "./jsonl.js";

export type IdKind = "author" | "work" | "record" | "mention" | "count" | "run";

export interface Meta {
  schema_version: number;
  counters: Record<IdKind, number>;
  created_at: string;
  updated_at: string;
}

export interface LockInfo {
  pid: number;
  host: string;
  acquired_at: string;
}

const SCHEMA_VERSION = 1;
const LOCK_STALE_MS = 6 * 60 * 60 * 1000; // 6 hours

export class StateStore {
  private _meta: Meta | null = null;

  constructor(private readonly paths: Paths) {}

  /** Ensure directories exist and load (or create) meta.json. */
  init(): Meta {
    fs.mkdirSync(this.paths.state, { recursive: true });
    fs.mkdirSync(this.paths.cache, { recursive: true });
    fs.mkdirSync(this.paths.logs, { recursive: true });
    const file = this.paths.stateFile("meta.json");
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Meta;
      if (raw.schema_version !== SCHEMA_VERSION) {
        throw new Error(`state schema_version ${raw.schema_version} not supported (expected ${SCHEMA_VERSION})`);
      }
      this._meta = raw;
    } else {
      const now = new Date().toISOString();
      this._meta = {
        schema_version: SCHEMA_VERSION,
        counters: { author: 0, work: 0, record: 0, mention: 0, count: 0, run: 0 },
        created_at: now,
        updated_at: now,
      };
      this.saveMeta();
    }
    return this._meta;
  }

  /** Current metadata (loads it if init() has not been called yet). */
  meta(): Meta {
    if (!this._meta) return this.init();
    return this._meta;
  }

  saveMeta(): void {
    if (!this._meta) return;
    this._meta.updated_at = new Date().toISOString();
    const file = this.paths.stateFile("meta.json");
    const tmp = file + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(this._meta, null, 2), "utf8");
    fs.renameSync(tmp, file);
  }

  /** Allocate the next id for a kind, persisting immediately. */
  nextId(kind: IdKind): number {
    const meta = this.meta();
    meta.counters[kind] = (meta.counters[kind] ?? 0) + 1;
    this.saveMeta();
    return meta.counters[kind];
  }

  append(name: string, obj: unknown): void {
    appendJsonl(this.paths.stateFile(name), obj);
  }

  replay<T>(name: string) {
    return replayJsonl<T>(this.paths.stateFile(name));
  }

  count(name: string): number {
    return countJsonl(this.paths.stateFile(name));
  }

  exists(name: string): boolean {
    return fs.existsSync(this.paths.stateFile(name));
  }

  // ---- locking -----------------------------------------------------------

  private lockFile(): string {
    return path.join(this.paths.state, ".lock");
  }

  /** Prevent concurrent writers. Throws when a fresh lock exists. */
  acquireLock(): LockInfo {
    fs.mkdirSync(this.paths.state, { recursive: true });
    const file = this.lockFile();
    if (fs.existsSync(file)) {
      try {
        const existing = JSON.parse(fs.readFileSync(file, "utf8")) as LockInfo;
        const age = Date.now() - new Date(existing.acquired_at).getTime();
        if (age < LOCK_STALE_MS) {
          throw new Error(
            `state directory is locked by pid ${existing.pid} since ${existing.acquired_at}. ` +
              `If this is stale, delete ${file}`
          );
        }
        console.warn(`taking over stale lock (acquired ${existing.acquired_at})`);
      } catch (err) {
        if (err instanceof SyntaxError) {
          console.warn("removing unreadable lock file");
        } else {
          throw err;
        }
      }
    }
    const info: LockInfo = {
      pid: process.pid,
      host: os.hostname(),
      acquired_at: new Date().toISOString(),
    };
    fs.writeFileSync(file, JSON.stringify(info, null, 2), "utf8");
    return info;
  }

  releaseLock(): void {
    const file = this.lockFile();
    if (fs.existsSync(file)) fs.rmSync(file);
  }

  /** Compact: rewrite a JSONL file keeping only the last line per key. */
  compact(name: string, keyOf: (row: Record<string, unknown>) => string): { before: number; after: number } {
    const file = this.paths.stateFile(name);
    const { rows, errors } = replayJsonl<Record<string, unknown>>(file);
    if (errors.length > 0) {
      throw new Error(`${name}: ${errors.length} malformed line(s); fix or delete them before compacting`);
    }
    const latest = new Map<string, Record<string, unknown>>();
    for (const row of rows) latest.set(keyOf(row), row);
    writeJsonlAtomic(file, [...latest.values()]);
    return { before: rows.length, after: latest.size };
  }
}
