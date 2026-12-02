import type { Config } from "../config.js";
import type { Paths } from "../fs/paths.js";
import { StateStore } from "../fs/state.js";
import { appendJsonl, replayJsonl } from "../fs/jsonl.js";
import { HttpClient } from "../http/client.js";
import { AltmetricClient } from "../providers/altmetric/client.js";
import {
  normalizeAltmetricCounts,
  normalizeAltmetricPosts,
  doiFromCounts,
} from "../providers/altmetric/normalize.js";
import { saveRaw } from "../util/rawArchive.js";
import { say } from "../util/log.js";
import type { IdentifierRow, MentionRow } from "../state/models.js";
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

export interface EnrichStats {
  works: number;
  ok: number;
  notFound: number;
  errors: number;
  counts: number;
  mentions: number;
  requests: number;
  tier: "mention" | "count" | "none" | "missing_key";
}

/**
 * Phase 5: Altmetric enrichment.
 *  - counts endpoint always attempted (tier auto/counts/full)
 *  - fetch endpoint attempted only while the tier allows; a 403 switches the
 *    whole run to counts-only after the first refusal (spec §7.2)
 */
export async function runEnrichAltmetric(paths: Paths, store: StateStore, cfg: Config, opts: { author?: string; force?: boolean; limit?: number }): Promise<EnrichStats> {
  if (!cfg.ALTMETRIC_KEY) throw new Error("ALTMETRIC_KEY not configured");
  const works = loadWorksFor(paths, opts.author);
  if (works.length === 0) throw new Error("no works in state — run `harvest works` first");

  const idsByWork = loadIdentifiersByWork(paths);
  const jobs = loadJobsFor(paths, "altmetric");
  const knownMentions = new Set<string>();
  for (const m of replayJsonl<MentionRow>(paths.stateFile("mentions.jsonl")).rows) {
    if (m.provider === "altmetric") knownMentions.add(m.provider_mention_id);
  }

  const http = new HttpClient({
    userAgent: cfg.USER_AGENT,
    minDelayMs: cfg.ALTMETRIC_DELAY_MS,
    jitterMs: cfg.HTTP_JITTER_MS,
    restEvery: cfg.HTTP_REST_EVERY,
    restMs: cfg.HTTP_REST_MS,
    restJitterMs: cfg.HTTP_REST_JITTER_MS,
  });
  const client = new AltmetricClient({ key: cfg.ALTMETRIC_KEY, http });

  const stats: EnrichStats = { works: works.length, ok: 0, notFound: 0, errors: 0, counts: 0, mentions: 0, requests: 0, tier: "none" };
  const fetchAllowed = cfg.ALTMETRIC_TIER !== "counts";
  const now = () => new Date().toISOString();
  const startedAt = now();

  for (const work of works) {
    if (opts.limit && stats.ok + stats.notFound >= opts.limit) break;

    const countsJobKey = `${work.work_id}|altmetric|counts`;
    const job = jobs.get(countsJobKey);
    if (!opts.force && job && jobFresh(job, cfg.REFRESH_DAYS)) continue;

    const ids = idsByWork.get(work.work_id) ?? [];
    const doi = ids.find((i) => i.scheme === "doi")?.value ?? null;
    const pmid = ids.find((i) => i.scheme === "pmid")?.value ?? null;
    if (!doi && !pmid) {
      markJob(paths, countsJobKey, "skipped", "no doi/pmid", now());
      continue;
    }
    const idType = doi ? "doi" : "pmid";
    const idValue = (doi ?? pmid)!;

    // ---- counts ----
    const counts = await client.counts(idType, idValue);
    stats.requests = http.requestCount;
    const fetchedAt = now();
    if (counts.kind === "error") {
      stats.errors++;
      markJob(paths, countsJobKey, "error", counts.message, fetchedAt);
      continue;
    }
    if (counts.kind === "not_found") {
      stats.notFound++;
      markJob(paths, countsJobKey, "no_data", null, fetchedAt);
      recordProviderRow(paths, providerRecord(store.nextId("record"), work.work_id, "altmetric", { idType, idValue }, "none", fetchedAt));
      continue;
    }
    if (counts.kind === "forbidden") {
      // The counts endpoint itself rejected us: the key/tier is invalid.
      throw new Error("Altmetric counts endpoint returned 403 — check ALTMETRIC_KEY validity/tier");
    }
    if (counts.kind === "missing_key") {
      throw new Error("ALTMETRIC_KEY missing mid-run"); // config changed underneath us
    }

    const recordId = store.nextId("record");
    const rawPath = saveRaw(paths, {
      provider: "altmetric",
      scope: String(work.work_id),
      name: "counts",
      result: client.lastRaw!,
      keep: cfg.RAW_KEEP,
    });
    stats.ok++;

    const countRows = normalizeAltmetricCounts({ workId: work.work_id, recordId, counts: counts.data, fetchedAt });

    // ---- mentions (only while the tier allows) ----
    let mentionRows: MentionRow[] = [];
    if (fetchAllowed && !client.fetchForbidden && cfg.ALTMETRIC_TIER !== "counts") {
      const posts = await client.posts(idType, idValue);
      stats.requests = http.requestCount;
      if (posts.kind === "ok") {
        mentionRows = normalizeAltmetricPosts({
          workId: work.work_id,
          recordId,
          posts: posts.data,
          fetchedAt,
          nextMentionId: () => store.nextId("mention"),
        });
        saveRaw(paths, {
          provider: "altmetric",
          scope: String(work.work_id),
          name: "fetch",
          result: client.lastRaw!,
          keep: cfg.RAW_KEEP,
        });
      } else if (posts.kind === "forbidden") {
        // Counts-only tier: log once, never call fetch again this run.
        say("altmetric: fetch endpoint forbidden — falling back to counts-only for this run");
        client.fetchForbidden = true;
      } else if (posts.kind === "error") {
        stats.errors++;
      }
    }

    // ---- persist ----
    const tier = mentionRows.length > 0 ? "mention" : "count";
    stats.tier = tier;
    recordProviderRow(paths, providerRecord(recordId, work.work_id, "altmetric", { idType, idValue }, tier, fetchedAt, {
      provider_record_id: counts.data.altmetric_id != null ? String(counts.data.altmetric_id) : null,
      title: counts.data.title ?? null,
      as_of: null,
      http_status: client.lastRaw?.status ?? null,
      raw_path: rawPath,
    }));
    for (const c of countRows) {
      appendJsonl(paths.stateFile("counts.jsonl"), { ...c, count_id: store.nextId("count") });
      stats.counts++;
    }
    let written = 0;
    for (const m of mentionRows) {
      if (knownMentions.has(m.provider_mention_id)) continue;
      appendJsonl(paths.stateFile("mentions.jsonl"), m);
      knownMentions.add(m.provider_mention_id);
      written++;
    }
    stats.mentions += written;

    // Bridge identifier: Altmetric's own DOI (canonical) may differ in case/encoding.
    const altDoi = doiFromCounts(counts.data);
    if (altDoi && doi && altDoi !== doi) {
      ensureIdentifier(paths, replayJsonl<IdentifierRow>(paths.stateFile("identifiers.jsonl")).rows, {
        work_id: work.work_id,
        scheme: "doi",
        value: altDoi,
        source: "altmetric",
        confidence: 0.9,
      });
    }
    markJob(paths, countsJobKey, "done", null, now());
  }

  appendJsonl(paths.stateFile("runs.jsonl"), {
    run_id: store.nextId("run"),
    provider: "altmetric",
    author_key: opts.author ?? "all",
    started_at: startedAt,
    finished_at: now(),
    status: stats.errors > 0 ? "partial" : "ok",
    requests: stats.requests,
    errors: stats.errors,
    notes: `works=${stats.works} ok=${stats.ok} not_found=${stats.notFound} counts=${stats.counts} mentions=${stats.mentions}`,
  });

  say("");
  say(
    `altmetric enrich: works=${stats.works} ok=${stats.ok} not_found=${stats.notFound} ` +
      `errors=${stats.errors} counts=${stats.counts} mentions=${stats.mentions} requests=${stats.requests}`
  );
  return stats;
}
