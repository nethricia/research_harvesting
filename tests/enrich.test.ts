import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getConfig, resetConfig } from "../src/config.js";
import { createPaths } from "../src/fs/paths.js";
import { StateStore } from "../src/fs/state.js";
import { writeJsonlAtomic } from "../src/fs/jsonl.js";
import { runEnrichPlumx } from "../src/pipeline/enrichPlumx.js";
import type { WorkRow, IdentifierRow, WorkAuthorRow } from "../src/state/models.js";
import { fakeFetch, pathIs, pathStartsWith } from "./helpers/fakeFetch.js";

const DOI = "10.1016/j.focha.2026.101340";
const EID = "2-s2.0-105040769080";

const ARTIFACT = {
  identifier: { doi: [{ value: DOI }], pmid: [] },
  bibliographic_data: {
    artifact_title: "PlumX Title",
    publication_title: "Food Chemistry: X",
    issn: "2772753X",
    publication_date: "2026-09-01T00:00:00",
  },
  plum_print_counts: {
    capture: { total: 8, name: "capture" },
    mention: { total: 1, name: "mention" },
  },
  sort_count: {
    capture: { count_types: [{ name: "READER_COUNT", total: 8, sources: [{ name: "Mendeley", total: 8, uri: "https://mendeley/x" }] }] },
    mention: { count_types: [{ name: "NEWS_COUNT", total: 1, sources: [{ name: "NEWS", total: 1 }] }] },
  },
  refresh_date: "30 Nov 2026",
  artifact_type: "REVIEW",
  id: "plumx-artifact-1",
};

const NEWS_PAGE_0 = {
  news: {
    total: 3,
    offset: 0,
    page_total: 2,
    metric_counts: { name: "NEWS_COUNT", total: 3 },
    artifacts: [
      { id: "m-1", create_date: 1790251200000, title: { label: "News without URL" }, source: { label: "Chemicals & Chemistry Daily", link: "https://pubmed.ncbi.nlm.nih.gov" }, snippet: "excerpt 1", ref_id: { type: "url", value: DOI } },
      { id: "m-2", create_date: 1787662800000, title: { label: "News with URL", link: "https://www.example.com/story?utm_source=x" }, source: { label: "Detik", link: "https://detik.com" }, snippet: "excerpt 2" },
    ],
  },
};

const NEWS_PAGE_1 = {
  news: {
    total: 3,
    offset: 2,
    page_total: 1,
    artifacts: [{ id: "m-3", create_date: 1785000000000, title: { label: "Third item" }, snippet: "excerpt 3" }],
  },
};

const GROUPS = { news: { total: 3, artifacts: [{ id: "m-1" }] }, blog: { total: 0 }, wikipedia: { total: 0 }, policy_citation: { total: 0 }, patents: { total: 0 }, clinical_citation: { total: 0 } };

let dir: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "harvest-enrich-"));
  process.env.HARVEST_ROOT = dir;
  resetConfig();

  const store = new StateStore(createPaths(dir));
  store.init();
  store.nextId("author");

  const work: WorkRow = { work_id: 1, title: null, journal: null, year: null, type: null, created_at: "t", updated_at: "t" };
  writeJsonlAtomic(path.join(dir, "data/state/works.jsonl"), [work]);
  const ids: IdentifierRow[] = [
    { work_id: 1, scheme: "doi", value: DOI, source: "scopus", confidence: 1 },
    { work_id: 1, scheme: "scopus_eid", value: EID, source: "scopus", confidence: 1 },
  ];
  writeJsonlAtomic(path.join(dir, "data/state/identifiers.jsonl"), ids);
  const link: WorkAuthorRow = { work_id: 1, author_id: 1, author_key: "scopus_1", position: null, source: "scopus", created_at: "t" };
  writeJsonlAtomic(path.join(dir, "data/state/work_authors.jsonl"), [link]);
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.HARVEST_ROOT;
  resetConfig();
});

function plumxRoutes() {
  return [
    { match: (u: string) => u.includes("/metricsEvidence/news") && new URL(u).searchParams.get("offset") === "0", respond: () => ({ status: 200, json: NEWS_PAGE_0 }) },
    { match: (u: string) => u.includes("/metricsEvidence/news") && new URL(u).searchParams.get("offset") === "2", respond: () => ({ status: 200, json: NEWS_PAGE_1 }) },
    { match: (u: string) => u.includes("/metricsEvidence?size=1"), respond: () => ({ status: 200, json: GROUPS }) },
    { match: pathIs(`/api/v1/artifact/doi/${DOI}`) || pathIs(`/api/v1/artifact/elsevierId/${EID}`), respond: () => ({ status: 200, json: ARTIFACT }) },
  ];
}

function cfgWith(fetchImpl: unknown) {
  void fetchImpl;
  return getConfig(dir);
}

function run(routes: Parameters<typeof fakeFetch>[0], runOpts: { force?: boolean } = {}) {
  // runEnrichPlumx builds its own HttpClient, so we intercept global fetch instead.
  const original = globalThis.fetch;
  globalThis.fetch = fakeFetch(routes) as unknown as typeof fetch;
  const paths = createPaths(dir);
  const store = new StateStore(paths);
  store.init();
  const cfg = cfgWith(fakeFetch(routes));
  return runEnrichPlumx(paths, store, cfg, {
    provider: "plumx",
    resume: true,
    force: runOpts.force === true,
  }).finally(() => {
    globalThis.fetch = original;
  });
}

describe("runEnrichPlumx (phases 3+4)", () => {
  it("produces records, counts, mentions, and backfills biblio", async () => {
    const stats = await run(plumxRoutes());
    expect(stats.artifactOk).toBe(1);
    expect(stats.notFound).toBe(0);
    expect(stats.errors).toBe(0);

    // counts: 2 from plum_print_counts + 2 breakdown rows
    const counts = readJsonl<any>(path.join(dir, "data/state/counts.jsonl"));
    expect(counts).toHaveLength(4);
    const newsCount = counts.find((c) => c.metric === "NEWS_COUNT");
    expect(newsCount.category).toBe("mention");
    expect(newsCount.value).toBe(1);
    expect(newsCount.as_of).toBe("2026-11-30");
    const captureTotal = counts.find((c) => c.metric === "PLUM_PRINT_capture");
    expect(captureTotal.value).toBe(8);

    // provider record: tier mention, as_of from refresh_date, raw archived
    const records = readJsonl<any>(path.join(dir, "data/state/provider_records.jsonl"));
    expect(records).toHaveLength(1);
    expect(records[0].coverage_tier).toBe("mention");
    expect(records[0].provider_record_id).toBe("plumx-artifact-1");
    expect(records[0].as_of).toBe("2026-11-30");
    expect(records[0].raw_path).toContain("plumx/1/artifact-");

    // work row backfilled from bibliographic_data
    const works = readJsonl<any>(path.join(dir, "data/state/works.jsonl"));
    expect(works[0].title).toBe("PlumX Title");
    expect(works[0].journal).toBe("Food Chemistry: X");
    expect(works[0].year).toBe(2026);

    // mentions: 3 news rows across 2 pages, deduped by UUID
    const mentions = readJsonl<any>(path.join(dir, "data/state/mentions.jsonl"));
    expect(mentions).toHaveLength(3);
    const m1 = mentions.find((m) => m.provider_mention_id === "m-1");
    expect(m1.source_type).toBe("news");
    expect(m1.outlet).toBe("Chemicals & Chemistry Daily");
    expect(m1.url).toBeNull(); // news without a URL is retained
    const m2 = mentions.find((m) => m.provider_mention_id === "m-2");
    expect(m2.url).toBe("https://www.example.com/story?utm_source=x");
    expect(m2.url_canonical).toBe("https://example.com/story");
    expect(m2.outlet_domain).toBe("example.com");
    expect(m2.posted_at).toBe(new Date(1787662800000).toISOString());
  });

  it("is idempotent on re-run (freshness skips, no duplicate mentions)", async () => {
    const stats = await run(plumxRoutes());
    expect(stats.artifactOk).toBe(0);
    expect(stats.mentions).toBe(0);
    const mentions = readJsonl<any>(path.join(dir, "data/state/mentions.jsonl"));
    expect(mentions).toHaveLength(3);
    const ids = new Set(mentions.map((m) => m.provider_mention_id));
    expect(ids.size).toBe(3);
  });

  it("--force refetches and still yields no duplicate mentions", async () => {
    const stats = await run(plumxRoutes(), { force: true });
    expect(stats.artifactOk).toBe(1);
    expect(stats.mentions).toBe(0); // all ids already known
    const mentions = readJsonl<any>(path.join(dir, "data/state/mentions.jsonl"));
    expect(mentions).toHaveLength(3);
  });

  it("handles a 404-style body as no_data, not error", async () => {
    // fresh state dir for a not_found work
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "harvest-enrich-nf-"));
    process.env.HARVEST_ROOT = dir2;
    resetConfig();
    try {
      const store = new StateStore(createPaths(dir2));
      store.init();
      store.nextId("author");
      writeJsonlAtomic(path.join(dir2, "data/state/works.jsonl"), [{ work_id: 1, title: null, journal: null, year: null, type: null, created_at: "t", updated_at: "t" }]);
      writeJsonlAtomic(path.join(dir2, "data/state/identifiers.jsonl"), [{ work_id: 1, scheme: "doi", value: "10.9/missing", source: "scopus", confidence: 1 }]);

      const original = globalThis.fetch;
      globalThis.fetch = fakeFetch([
        { match: pathStartsWith("/api/v1/artifact/doi/10.9/missing"), respond: () => ({ status: 200, json: { errorCode: "NOT_FOUND", isSuccess: false, httpStatus: 404 } }) },
      ]) as unknown as typeof fetch;
      try {
        const paths = createPaths(dir2);
        const store2 = new StateStore(paths);
        store2.init();
        const stats = await runEnrichPlumx(paths, store2, cfgWith(null), { provider: "plumx", resume: true, force: false });
        expect(stats.notFound).toBe(1);
        const records = readJsonl<any>(path.join(dir2, "data/state/provider_records.jsonl"));
        expect(records[0].coverage_tier).toBe("none");
        const jobs = readJsonl<any>(path.join(dir2, "data/state/jobs.jsonl"));
        expect(jobs.some((j) => j.scope === "artifact" && j.status === "no_data")).toBe(true);
      } finally {
        globalThis.fetch = original;
      }
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
      process.env.HARVEST_ROOT = dir;
      resetConfig();
    }
  });
});

function readJsonl<T>(file: string): T[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
