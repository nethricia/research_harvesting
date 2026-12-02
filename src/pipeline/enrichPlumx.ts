import fs from "node:fs";
import path from "node:path";
import type { Config } from "../config.js";
import type { Paths } from "../fs/paths.js";
import { StateStore } from "../fs/state.js";
import { appendJsonl, replayJsonl } from "../fs/jsonl.js";
import { HttpClient } from "../http/client.js";
import { PlumxClient, PLUMX_GROUPS, type PlumxEvidenceRow } from "../providers/plumx/client.js";
import {
  normalizeArtifact,
  normalizeEvidenceRows,
} from "../providers/plumx/normalize.js";
import { saveRaw } from "../util/rawArchive.js";
import { say } from "../util/log.js";
import type { CountRow, IdentifierRow, MentionRow, ProviderRecordRow, WorkRow } from "../state/models.js";
import {
  backfillWork,
  ensureIdentifier,
  jobFresh,
  loadIdentifiersByWork,
  loadJobsFor,
  loadWorksFor,
  markJob,
  providerRecord,
  recordProviderRow,
} from "./worksState.js";

export interface EnrichOptions {
  provider: string; // "plumx" for phases 3-4
  author?: string; // author_key filter or "all"
  resume: boolean;
  force: boolean;
  limit?: number; // max works per run (testing)
}

const FRESH_MS = 7 * 24 * 60 * 60 * 1000; // REFRESH_DAYS default, per spec

interface EnrichStats {
  works: number;
  artifactOk: number;
  notFound: number;
  errors: number;
  counts: number;
  mentions: number;
  requests: number;
}

/**
 * Phase 3+4: PlumX enrichment.
 *  - artifact summary  -> provider_records + counts (+ biblio backfill + discovered ids)
 *  - evidence groups   -> mentions (paginated, group-scoped jobs)
 */
export async function runEnrichPlumx(paths: Paths, store: StateStore, cfg: Config, opts: EnrichOptions): Promise<EnrichStats> {
  const works = loadWorksFor(paths, opts.author);
  if (works.length === 0) throw new Error("no works in state — run `harvest works` first");

  const identifiers = replayJsonl<IdentifierRow>(paths.stateFile("identifiers.jsonl")).rows;
  const idsByWork = loadIdentifiersByWork(paths);

  const jobs = loadJobsFor(paths, "plumx");
  const knownMentions = new Set<string>();
  for (const m of replayJsonl<MentionRow>(paths.stateFile("mentions.jsonl")).rows) {
    if (m.provider === "plumx") knownMentions.add(m.provider_mention_id);
  }

  const http = new HttpClient({
    userAgent: cfg.USER_AGENT,
    minDelayMs: cfg.PLUMX_DELAY_MS,
    jitterMs: cfg.HTTP_JITTER_MS,
    restEvery: cfg.HTTP_REST_EVERY,
    restMs: cfg.HTTP_REST_MS,
    restJitterMs: cfg.HTTP_REST_JITTER_MS,
  });
  const client = new PlumxClient({ base: cfg.PLUMX_BASE, http });

  const stats: EnrichStats = { works: works.length, artifactOk: 0, notFound: 0, errors: 0, counts: 0, mentions: 0, requests: 0 };
  const now = () => new Date().toISOString();
  const startedAt = now();
  
  for (const work of works) {
    if (opts.limit && stats.artifactOk + stats.notFound >= opts.limit) break;

    const artifactJobKey = `${work.work_id}|plumx|artifact`;
    const job = jobs.get(artifactJobKey);
    if (!opts.force && job && jobFresh(job, cfg.REFRESH_DAYS)) continue;

    const ids = idsByWork.get(work.work_id) ?? [];
    const doi = ids.find((i) => i.scheme === "doi")?.value ?? null;
    const pmid = ids.find((i) => i.scheme === "pmid")?.value ?? null;
    const eid = ids.find((i) => i.scheme === "scopus_eid")?.value ?? null;

    if (!doi && !pmid && !eid) {
      markJob(paths, artifactJobKey, "skipped", "no usable identifier", now());
      continue;
    }

    // ---- artifact summary (Phase 3) ----
    const resolved = await client.resolveArtifact({ doi, pmid, elsevierId: eid });
    stats.requests = http.requestCount;
    const fetchedAt = now();

    if (resolved.kind === "not_found") {
      stats.notFound++;
      markJob(paths, artifactJobKey, "no_data", null, fetchedAt);
      recordProviderRow(
        paths,
        providerRecord(store.nextId("record"), work.work_id, "plumx", {
          idType: doi ? "doi" : pmid ? "pmid" : "elsevierId",
          idValue: doi ?? pmid ?? eid ?? "",
        }, "none", fetchedAt)
      );
      continue;
    }
    if (resolved.kind === "error") {
      stats.errors++;
      markJob(paths, artifactJobKey, "error", resolved.message, fetchedAt);
      continue;
    }

    const { idType, idValue, artifact } = resolved;
    const rawPath = saveRaw(paths, {
      provider: "plumx",
      scope: String(work.work_id),
      name: "artifact",
      result: client.lastRaw!,
      keep: cfg.RAW_KEEP,
    });
    const recordId = store.nextId("record");
    const norm = normalizeArtifact({
      workId: work.work_id,
      recordId,
      idType,
      idValue,
      artifact,
      fetchedAt,
      rawPath,
    });
    stats.artifactOk++;

    // Discover evidence groups BEFORE writing the record so coverage_tier
    // reflects mention availability (spec: tier = mention | count | none).
    const groups = await client.evidenceGroups(idType, idValue);
    stats.requests = http.requestCount;
    let anyMentions = false;
    if (groups.kind === "ok") {
      anyMentions = Object.values(groups.data).some((g) => (g?.total ?? 0) > 0);
    }
    norm.record.coverage_tier = anyMentions ? "mention" : "count";

    // backfill bibliographic data on the work row (only fills blanks; PlumX is
    // treated as supplementary to Scopus metadata here)
    backfillWork(paths, work.work_id, norm.biblio);

    // discovered identifiers (pmid from payload etc.)
    for (const disc of norm.discoveredIds) {
      if (ensureIdentifier(paths, identifiers, {
        work_id: work.work_id,
        scheme: disc.scheme,
        value: disc.value,
        source: "plumx",
        confidence: 1,
      })) {
        // appended
      }
    }

    recordProviderRow(paths, norm.record);
    for (const c of norm.counts) {
      appendJsonl(paths.stateFile("counts.jsonl"), { ...c, count_id: store.nextId("count") });
      stats.counts++;
    }
    markJob(paths, artifactJobKey, "done", null, fetchedAt);

    // ---- evidence groups (Phase 4) ----
    if (groups.kind !== "ok") {
      if (groups.kind === "error") stats.errors++;
      continue; // artifact was fine; evidence unavailable
    }
    const evidenceRaw = saveRaw(paths, {
      provider: "plumx",
      scope: String(work.work_id),
      name: "evidence-groups",
      result: client.lastRaw!,
      keep: cfg.RAW_KEEP,
    });
    void evidenceRaw;

    for (const group of PLUMX_GROUPS) {
      const info = groups.data[group];
      const total = info?.total ?? 0;
      if (total === 0) continue;

      const groupJobKey = `${work.work_id}|plumx|evidence:${group}`;
      const gJob = jobs.get(groupJobKey);
      if (!opts.force && gJob && jobFresh(gJob, cfg.REFRESH_DAYS) && gJob.status === "done") continue;

      const rows: PlumxEvidenceRow[] = [];
      let offset = 0;
      let pageErrors = 0;
      while (offset < total) {
        const page = await client.evidencePage(idType, idValue, group, offset, 200);
        stats.requests = http.requestCount;
        if (page.kind !== "ok") {
          pageErrors++;
          break;
        }
        const g = page.data[group];
        const artifacts = g?.artifacts ?? [];
        rows.push(...artifacts);
        if (artifacts.length === 0) break;
        offset += artifacts.length;
      }
      saveRaw(paths, {
        provider: "plumx",
        scope: String(work.work_id),
        name: `evidence-${group}`,
        result: client.lastRaw!,
        keep: cfg.RAW_KEEP,
      });

      if (pageErrors > 0 && rows.length === 0) {
        markJob(paths, groupJobKey, "error", "all pages failed", now());
        stats.errors++;
        continue;
      }

      const { mentions } = normalizeEvidenceRows({
        workId: work.work_id,
        recordId,
        group,
        rows,
        fetchedAt,
        nextMentionId: () => store.nextId("mention"),
      });
      let written = 0;
      for (const m of mentions) {
        if (knownMentions.has(m.provider_mention_id)) continue;
        appendJsonl(paths.stateFile("mentions.jsonl"), m);
        knownMentions.add(m.provider_mention_id);
        written++;
      }
      stats.mentions += written;
      markJob(paths, groupJobKey, "done", null, now());
    }
  }

  appendJsonl(paths.stateFile("runs.jsonl"), {
    run_id: store.nextId("run"),
    provider: "plumx",
    author_key: opts.author ?? "all",
    started_at: startedAt,
    finished_at: now(),
    status: stats.errors > 0 ? "partial" : "ok",
    requests: stats.requests,
    errors: stats.errors,
    notes: `works=${stats.works} artifact_ok=${stats.artifactOk} not_found=${stats.notFound} counts=${stats.counts} mentions=${stats.mentions}`,
  });

  say("");
  say(
    `plumx enrich: works=${stats.works} artifact_ok=${stats.artifactOk} not_found=${stats.notFound} ` +
      `errors=${stats.errors} counts=${stats.counts} mentions=${stats.mentions} requests=${stats.requests}`
  );
  return stats;
}
