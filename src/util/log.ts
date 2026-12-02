import fs from "node:fs";
import path from "node:path";
import pino from "pino";

let logger: pino.Logger | null = null;

/**
 * Structured logger writing JSON to logs/harvest-YYYYMMDD.log.
 * CLI output for humans goes through console directly.
 */
export function getLogger(root: string = process.cwd()): pino.Logger {
  if (logger) return logger;
  const dir = path.join(root, "logs");
  fs.mkdirSync(dir, { recursive: true });
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  logger = pino({ level: process.env.LOG_LEVEL ?? "info" }, fs.createWriteStream(path.join(dir, `harvest-${day}.log`), { flags: "a" }));
  return logger;
}

/** Human-facing console output (kept separate from structured logs). */
export function say(...args: unknown[]): void {
  console.log(...args);
}
