import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appendJsonl, countJsonl, replayJsonl, writeJsonlAtomic } from "../src/fs/jsonl.js";

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "harvest-jsonl-"));
}

describe("jsonl", () => {
  it("appends and replays rows", () => {
    const dir = tmp();
    const file = path.join(dir, "test.jsonl");
    appendJsonl(file, { a: 1 });
    appendJsonl(file, { a: 2 });
    const { rows, errors } = replayJsonl<{ a: number }>(file);
    expect(rows).toEqual([{ a: 1 }, { a: 2 }]);
    expect(errors).toEqual([]);
    expect(countJsonl(file)).toBe(2);
  });

  it("reports malformed lines", () => {
    const dir = tmp();
    const file = path.join(dir, "bad.jsonl");
    fs.writeFileSync(file, '{"a":1}\nnot json\n\n{"a":2}\n', "utf8");
    const { rows, errors } = replayJsonl<{ a: number }>(file);
    expect(rows).toEqual([{ a: 1 }, { a: 2 }]);
    expect(errors).toHaveLength(1);
    expect(errors[0].line).toBe(2);
  });

  it("atomic write replaces the file", () => {
    const dir = tmp();
    const file = path.join(dir, "w.jsonl");
    writeJsonlAtomic(file, [{ a: 1 }]);
    writeJsonlAtomic(file, [{ a: 2 }, { a: 3 }]);
    const { rows } = replayJsonl<{ a: number }>(file);
    expect(rows).toEqual([{ a: 2 }, { a: 3 }]);
    expect(fs.readdirSync(dir).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });

  it("returns empty results for missing files", () => {
    const { rows, errors } = replayJsonl(path.join(tmp(), "missing.jsonl"));
    expect(rows).toEqual([]);
    expect(errors).toEqual([]);
  });
});
