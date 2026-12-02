import { appendJsonl, replayJsonl } from "../fs/jsonl.js";
import type { Paths } from "../fs/paths.js";
import type { Config } from "../config.js";
import { StateStore } from "../fs/state.js";
import { HttpClient } from "../http/client.js";
import { DimensionsClient } from "../providers/dimensions/client.js";
import { saveRaw } from "../util/rawArchive.js";
import { say } from "../util/log.js";
import type { ProviderRecordRow } from "../state/models.js";
import {
  ensureIdentifier,
  jobFresh,
  loadIdentifiersByWork,
  loadJobsFor,
  loadWorksFor,
  markJob,
  providerRecord,
  recordProviderRow,
} from "./worksState.js";

export interface DimensionsStats {
  works: number;
  matched: number;
  batches: number;
  errors: number;
  counts: number;
  requests: number;
  surface: string | null;
}

/**
 * Phase 6: Dimensions enrichment (batched DOI queries).
 *  - batches of DIMENSIONS_BATCH_SIZE works by DOI
 *  - counts: times_cited + relative_citation_ratio + altmetric score
 *  - altmetric_id backfill bridges to the Altmetric provider
 */
export async function runEnrichDimensions(paths: Paths, store: StateStore, cfg: Config, opts: { author?: string; force?: boolean }): Promise<DimensionsStats> {
  if (!cfg.DIMENSIONS_KEY) throw new Error("DIMENSIONS_KEY not configured");
  const works = loadWorksFor(paths, opts.author);
  if (works.length === 0) throw new Error("no works in state — run `harvest works` first");

  const idsByWork = loadIdentifiersByWork(paths);
  const jobs = loadJobsFor(paths, "dimensions");

  const http = new HttpClient({
    userAgent: cfg.USER_AGENT,
    minDelayMs: cfg.DIMENSIONS_DELAY_MS,
    jitterMs: cfg.HTTP_JITTER_MS,
    restEvery: cfg.HTTP_REST_EVERY,
    restMs: cfg.HTTP_REST_MS,
    restJitterMs: cfg.HTTP_REST_JITTER_MS,
  });
  const client = new DimensionsClient({
    key: cfg.DIMENSIONS_KEY,
    mode: cfg.DIMENSIONS_API as "auto" | "analytics" | "cris",
    baseAnalytics: cfg.DIMENSIONS_BASE_ANALYTICS,
    baseCris: cfg.DIMENSIONS_BASE_CRIS,
    http,
  });

  const stats: DimensionsStats = { works: works.length, matched: 0, batches: 0, errors: 0, counts: 0, requests: 0, surface: null };
  const now = () => new Date().toISOString();
  const startedAt = now();
  const batchSize = cfg.DIMENSIONS_BATCH_SIZE;

  // Build the pending batch list: only works whose batch job is not fresh.
  const pending: Array<{ workId: number; doi: string }> = [];
  for (const work of works) {
    const doi = idsByWork.get(work.work_id)?.find((i) => i.scheme === "doi")?.value ?? null;
    if (!doi) continue; // Dimensions lookup is DOI-based
    const jobKey = `${work.work_id}|dimensions|batch`;
    const job = jobs.get(jobKey);
    if (!opts.force && job && jobFresh(job, cfg.REFRESH_DAYS)) continue;
    pending.push({ workId: work.work_id, doi });
  }

  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    const doiList = batch.map((b) => b.doi);
    const res = await client.publicationsByDois(doiList);
    stats.requests = http.requestCount;
    stats.batches++;
    const fetchedAt = now();

    if (res.kind === "missing_key") throw new Error("DIMENSIONS_KEY missing mid-run");
    if (res.kind === "unauthorized") {
      throw new Error(`Dimensions rejected credentials on ${res.base} — check DIMENSIONS_KEY/entitlement`);
    }
    if (res.kind === "error") {
      stats.errors++;
      for (const b of batch) markJob(paths, `${b.workId}|dimensions|batch`, "error", res.message, fetchedAt);
      continue;
    }

    stats.surface = res.base;
    saveRaw(paths, {
      provider: "dimensions",
      scope: `batch-${Math.floor(i / batchSize) + 1}`,
      name: "dsl",
      result: client.lastRaw!,
      keep: cfg.RAW_KEEP,
    });

    const byDoi = new Map<string, Record<string, unknown>>();
    for (const pub of res.data.publications ?? []) {
      const doi = typeof pub.doi === "string" ? pub.doi.toLowerCase() : null;
      if (doi) byDoi.set(doi, pub);
    }

    for (const b of batch) {
      const pub = byDoi.get(b.doi);
      if (!pub) {
        markJob(paths, `${b.workId}|dimensions|batch`, "no_data", null, fetchedAt);
        recordProviderRow(paths, providerRecord(store.nextId("record"), b.workId, "dimensions", { idType: "doi", idValue: b.doi }, "none", fetchedAt));
        continue;
      }
      const recordId = store.nextId("record");
      const row: ProviderRecordRow = providerRecord(recordId, b.workId, "dimensions", { idType: "doi", idValue: b.doi }, "count", fetchedAt, {
        provider_record_id: typeof pub.id === "string" ? pub.id : null,
        title: typeof pub.title === "string" ? pub.title : null,
        year: typeof pub.year === "number" ? pub.year : null,
      });
      recordProviderRow(paths, row);

      const pushCount = (metric: string, value: unknown, sourceName: string | null = null) => {
        if (typeof value !== "number" || !Number.isFinite(value)) return;
        appendJsonl(paths.stateFile("counts.jsonl"), {
          count_id: store.nextId("count"),
          record_id: recordId,
          work_id: b.workId,
          provider: "dimensions",
          category: metric === "ALT_METRIC" ? "attention" : "citation",
          metric,
          source_name: sourceName,
          source_uri: null,
          value,
          as_of: null,
          fetched_at: fetchedAt,
        });
        stats.counts++;
      };
      pushCount("CITED_BY_COUNT", pub.times_cited, "Dimensions");
      pushCount("RELATIVE_CITATION_RATIO", pub.relative_citation_ratio);
      pushCount("ALT_METRIC", pub.altmetric, "Altmetric (via Dimensions)");

      const altId = pub.altmetric_id;
      if (typeof altId === "string" && altId !== "") {
        ensureIdentifier(paths, replayJsonl<import("../state/models.js").IdentifierRow>(paths.stateFile("identifiers.jsonl")).rows, {
          work_id: b.workId,
          scheme: "altmetric_id",
          value: altId,
          source: "dimensions",
          confidence: 1,
        });
      }

      stats.matched++;
      markJob(paths, `${b.workId}|dimensions|batch`, "done", null, fetchedAt);
    }
  }

  appendJsonl(paths.stateFile("runs.jsonl"), {
    run_id: store.nextId("run"),
    provider: "dimensions",
    author_key: opts.author ?? "all",
    started_at: startedAt,
    finished_at: now(),
    status: stats.errors > 0 ? "partial" : "ok",
    requests: stats.requests,
    errors: stats.errors,
    notes: `works=${stats.works} batches=${stats.batches} matched=${stats.matched} counts=${stats.counts} surface=${stats.surface ?? "?"}`,
  });

  say("");
  say(
    `dimensions enrich: works=${stats.works} batches=${stats.batches} matched=${stats.matched} ` +
      `counts=${stats.counts} errors=${stats.errors} surface=${stats.surface ?? "?"} requests=${stats.requests}`
  );
  return stats;
}
