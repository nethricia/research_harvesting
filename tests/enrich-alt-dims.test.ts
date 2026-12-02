import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getConfig, resetConfig } from "../src/config.js";
import { createPaths } from "../src/fs/paths.js";
import { StateStore } from "../src/fs/state.js";
import { writeJsonlAtomic } from "../src/fs/jsonl.js";
import { runEnrichAltmetric } from "../src/pipeline/enrichAltmetric.js";
import { runEnrichDimensions } from "../src/pipeline/enrichDimensions.js";
import { fakeFetch, pathStartsWith } from "./helpers/fakeFetch.js";

const DOI = "10.1016/j.focha.2026.101340";
const DOI2 = "10.1016/j.heliyon.2026.e45532";

let dir: string;
let paths: ReturnType<typeof createPaths>;
let store: StateStore;
let cfg: ReturnType<typeof getConfig>;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "harvest-alt-"));
  process.env.HARVEST_ROOT = dir;
  process.env.ALTMETRIC_KEY = "test-key";
  process.env.DIMENSIONS_KEY = "test-key";
  resetConfig();
  cfg = getConfig(dir);
  paths = createPaths(dir);
  store = new StateStore(paths);
  store.init();
  store.nextId("author");
  writeJsonlAtomic(path.join(dir, "data/state/works.jsonl"), [
    { work_id: 1, title: null, journal: null, year: null, type: null, created_at: "t", updated_at: "t" },
    { work_id: 2, title: null, journal: null, year: null, type: null, created_at: "t", updated_at: "t" },
    { work_id: 3, title: null, journal: null, year: null, type: null, created_at: "t", updated_at: "t" },
  ]);
  writeJsonlAtomic(path.join(dir, "data/state/identifiers.jsonl"), [
    { work_id: 1, scheme: "doi", value: DOI, source: "scopus", confidence: 1 },
    { work_id: 2, scheme: "doi", value: DOI2, source: "scopus", confidence: 1 },
    { work_id: 3, scheme: "scopus_eid", value: "2-s2.0-1", source: "scopus", confidence: 1 }, // no DOI
  ]);
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.HARVEST_ROOT;
  delete process.env.ALTMETRIC_KEY;
  delete process.env.DIMENSIONS_KEY;
  resetConfig();
});

function withFetch(impl: unknown, fn: () => Promise<void>): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = impl as unknown as typeof fetch;
  return fn().finally(() => {
    globalThis.fetch = original;
  });
}

const COUNTS_BODY = {
  altmetric_id: 241939,
  score: 12.5,
  doi: DOI,
  title: "Some paper",
  cited_by_msm_count: 3,
  cited_by_feeds_count: 2,
  cited_by_policies_count: 1,
  cited_by_wikipedia_count: 0,
  readers_count: 40,
};

const FETCH_BODY = {
  altmetric_id: 241939,
  counts: { news: 3 },
  posts: {
    news: [
      { title: "Story A", url: "https://www.example.com/a?utm_source=x", posted_on: "2026-10-15T12:00:00.000Z", author: { name: "Kompas", url: "https://kompas.com" } },
      { title: "Story B", url: "https://example.com/b", posted_on: "2026-10-16T09:30:00.000Z", author: { name: "Detik" } },
    ],
    blogs: [{ title: "Blog post", url: "https://blog.example.org/p", posted_on: "2026-10-01T00:00:00.000Z", author: { name: "SciBlogger" } }],
  },
};

const DIMS_PUB = (doi: string, extra: Record<string, unknown> = {}) => ({
  id: `pub.${doi}`,
  doi,
  title: "Dimensions title",
  year: 2024,
  altmetric: 5.5,
  altmetric_id: "777",
  times_cited: 12,
  relative_citation_ratio: 1.4,
  ...extra,
});

describe("runEnrichAltmetric (Phase 5)", () => {
  it("captures counts + mentions, maps categories, dedupes", async () => {
    await withFetch(fakeFetch([
      { match: pathStartsWith("/v1/doi/") || pathStartsWith("/v1/pmid/"), respond: () => ({ status: 200, json: COUNTS_BODY }) },
      { match: pathStartsWith("/v1/fetch/"), respond: () => ({ status: 200, json: FETCH_BODY }) },
    ]), async () => {
      const paths2 = createPaths(dir);
      const store2 = new StateStore(paths2);
      store2.init();
      const stats = await runEnrichAltmetric(paths2, store2, cfg, { force: true });

      expect(stats.ok).toBe(2); // works 1 and 2 carry DOIs
      expect(stats.notFound).toBe(0);
      // same posts for both works -> identical mention hashes -> deduped to 3
      expect(stats.mentions).toBe(3);
      // counts: (score + msm + feeds + policies + readers) x 2 works
      const counts = readJsonl<any>(path.join(dir, "data/state/counts.jsonl")).filter((c) => c.provider === "altmetric");
      expect(counts).toHaveLength(10);
      const score = counts.find((c) => c.metric === "ATTENTION_SCORE");
      expect(score.category).toBe("attention");
      expect(score.value).toBe(12.5);
      const msm = counts.find((c) => c.metric === "cited_by_msm_count");
      expect(msm.category).toBe("mention");
      const readers = counts.find((c) => c.metric === "READERS_COUNT");
      expect(readers.category).toBe("capture");

      const mentions = readJsonl<any>(path.join(dir, "data/state/mentions.jsonl")).filter((m) => m.provider === "altmetric");
      expect(mentions).toHaveLength(3);
      const news = mentions.find((m) => m.title === "Story A");
      expect(news.source_type).toBe("news");
      expect(news.outlet).toBe("Kompas");
      expect(news.url_canonical).toBe("https://example.com/a");
      const blog = mentions.find((m) => m.source_type === "blog");
      expect(blog.source_subtype).toBe("blogs");

      const records = readJsonl<any>(path.join(dir, "data/state/provider_records.jsonl")).filter((r) => r.provider === "altmetric");
      expect(records).toHaveLength(2);
      expect(records[0].coverage_tier).toBe("mention");
      expect(records[0].provider_record_id).toBe("241939");
      expect(records[0].raw_path).toContain("altmetric/1/counts-");
    });
  });

  it("falls back to counts-only when fetch is forbidden, and does not retry per work", async () => {
    let fetchCalls = 0;
    await withFetch(fakeFetch([
      { match: pathStartsWith("/v1/doi/") || pathStartsWith("/v1/pmid/"), respond: () => ({ status: 200, json: COUNTS_BODY }) },
      { match: pathStartsWith("/v1/fetch/"), respond: () => { fetchCalls++; return { status: 403, text: "counts only" }; } },
    ]), async () => {
      const paths2 = createPaths(dir);
      const store2 = new StateStore(paths2);
      store2.init();
      const stats = await runEnrichAltmetric(paths2, store2, cfg, { force: true });
      expect(stats.ok).toBe(2);
      expect(stats.mentions).toBe(0);
      expect(fetchCalls).toBe(1); // one refusal only; never retried per work
      const records = readJsonl<any>(path.join(dir, "data/state/provider_records.jsonl")).filter((r) => r.provider === "altmetric");
      expect(records[records.length - 1].coverage_tier).toBe("count");
    });
  });

  it("marks 404 as no_data with a none-tier record", async () => {
    await withFetch(fakeFetch([
      { match: pathStartsWith("/v1/doi/") || pathStartsWith("/v1/pmid/"), respond: () => ({ status: 404, text: "Not found" }) },
    ]), async () => {
      const paths2 = createPaths(dir);
      const store2 = new StateStore(paths2);
      store2.init();
      const stats = await runEnrichAltmetric(paths2, store2, cfg, { force: true });
      expect(stats.notFound).toBe(2);
      const records = readJsonl<any>(path.join(dir, "data/state/provider_records.jsonl")).filter((r) => r.provider === "altmetric");
      expect(records[records.length - 1].coverage_tier).toBe("none");
    });
  });

  it("skips works without doi/pmid", async () => {
    await withFetch(fakeFetch([
      { match: pathStartsWith("/v1/doi/") || pathStartsWith("/v1/pmid/"), respond: () => ({ status: 200, json: COUNTS_BODY }) },
      { match: pathStartsWith("/v1/fetch/"), respond: () => ({ status: 200, json: { posts: {} } }) },
    ]), async () => {
      const paths2 = createPaths(dir);
      const store2 = new StateStore(paths2);
      store2.init();
      const stats = await runEnrichAltmetric(paths2, store2, cfg, { force: true });
      // work 3 has only an EID -> skipped
      const jobs = readJsonl<any>(path.join(dir, "data/state/jobs.jsonl")).filter((j) => j.provider === "altmetric" && j.work_id === 3);
      expect(jobs[jobs.length - 1].status).toBe("skipped");
      expect(stats.ok).toBe(2); // works 1 and 2
    });
  });
});

describe("runEnrichDimensions (Phase 6)", () => {
  it("batches DOI queries, maps counts, backfills altmetric_id", async () => {
    let dslBody = "";
    await withFetch(fakeFetch([
      { match: pathStartsWith("/api/auth", "POST"), respond: () => ({ status: 200, json: { token: "tok" } }) },
      {
        match: pathStartsWith("/api/dsl/v2", "POST"),
        respond: (url, init) => {
          void url;
          dslBody = String(init.body);
          return { status: 200, json: { publications: [DIMS_PUB(DOI)] } }; // work 2 not returned
        },
      },
    ]), async () => {
      const paths2 = createPaths(dir);
      const store2 = new StateStore(paths2);
      store2.init();
      const stats = await runEnrichDimensions(paths2, store2, cfg, { force: true });

      expect(stats.batches).toBe(1);
      expect(stats.matched).toBe(1);
      expect(stats.counts).toBe(3);
      expect(stats.surface).toBe("https://app.dimensions.ai");
      expect(dslBody).toContain(`"${DOI}"`);
      expect(dslBody).toContain(`"${DOI2}"`); // both in one batch

      const counts = readJsonl<any>(path.join(dir, "data/state/counts.jsonl")).filter((c) => c.provider === "dimensions");
      expect(counts.map((c) => c.metric).sort()).toEqual(["ALT_METRIC", "CITED_BY_COUNT", "RELATIVE_CITATION_RATIO"]);
      const alt = counts.find((c) => c.metric === "ALT_METRIC");
      expect(alt.category).toBe("attention");

      const records = readJsonl<any>(path.join(dir, "data/state/provider_records.jsonl")).filter((r) => r.provider === "dimensions");
      expect(records).toHaveLength(2); // one matched, one none-tier for work 2
      const tiers = records.map((r) => `${r.work_id}:${r.coverage_tier}`).sort();
      expect(tiers).toEqual(["1:count", "2:none"]);

      const ids = readJsonl<any>(path.join(dir, "data/state/identifiers.jsonl")).filter((i) => i.scheme === "altmetric_id");
      expect(ids).toHaveLength(1);
      expect(ids[0].work_id).toBe(1);
      expect(ids[0].value).toBe("777");
    });
  });

  it("throws a clear error without a key", async () => {
    await withFetch(fakeFetch([]), async () => {
      const paths2 = createPaths(dir);
      const store2 = new StateStore(paths2);
      store2.init();
      const noKey = { ...cfg, DIMENSIONS_KEY: "" };
      await expect(runEnrichDimensions(paths2, store2, noKey, { force: true })).rejects.toThrow(/DIMENSIONS_KEY/);
    });
  });
});

function readJsonl<T>(file: string): T[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
