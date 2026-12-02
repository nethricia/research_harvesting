import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createPaths } from "../src/fs/paths.js";
import { StateStore } from "../src/fs/state.js";

function makeStore(): { store: StateStore; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harvest-state-"));
  return { store: new StateStore(createPaths(dir)), dir };
}

describe("StateStore", () => {
  it("initialises meta.json and allocates unique ids", () => {
    const { store } = makeStore();
    const meta = store.init();
    expect(meta.schema_version).toBe(1);
    const ids = new Set<number>();
    for (let i = 0; i < 5; i++) ids.add(store.nextId("work"));
    expect(ids.size).toBe(5);
    expect(store.nextId("work")).toBe(6);
    expect(store.nextId("author")).toBe(1);
  });

  it("reloads counters from disk", () => {
    const { store, dir } = makeStore();
    store.init();
    store.nextId("mention");
    store.nextId("mention");
    const again = new StateStore(createPaths(dir));
    again.init();
    expect(again.nextId("mention")).toBe(3);
  });

  it("blocks a second writer with a fresh lock", () => {
    const { store, dir } = makeStore();
    store.init();
    store.acquireLock();
    const second = new StateStore(createPaths(dir));
    expect(() => second.acquireLock()).toThrow(/locked/);
    store.releaseLock();
    expect(() => second.acquireLock()).not.toThrow();
  });

  it("takes over a stale lock", () => {
    const { store, dir } = makeStore();
    store.init();
    const lock = path.join(dir, "data", "state", ".lock");
    fs.writeFileSync(
      lock,
      JSON.stringify({ pid: 1, host: "old", acquired_at: new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString() }),
      "utf8"
    );
    expect(() => store.acquireLock()).not.toThrow();
  });

  it("compacts keeping the last line per key", () => {
    const { store } = makeStore();
    store.init();
    store.append("authors.jsonl", { author_id: 1, author_key: "a", name: "old" });
    store.append("authors.jsonl", { author_id: 1, author_key: "a", name: "new" });
    store.append("authors.jsonl", { author_id: 2, author_key: "b", name: "b" });
    const res = store.compact("authors.jsonl", (r) => String(r.author_key));
    expect(res).toEqual({ before: 3, after: 2 });
    const rows = store.replay<{ author_key: string; name: string }>("authors.jsonl").rows;
    expect(rows).toContainEqual({ author_id: 1, author_key: "a", name: "new" });
    expect(rows).toContainEqual({ author_id: 2, author_key: "b", name: "b" });
    expect(rows).toHaveLength(2);
  });

  it("refuses to compact malformed lines", () => {
    const { store, dir } = makeStore();
    store.init();
    fs.appendFileSync(path.join(dir, "data", "state", "works.jsonl"), "{broken\n", "utf8");
    expect(() => store.compact("works.jsonl", (r) => String(r.work_id))).toThrow(/malformed/);
  });
});
