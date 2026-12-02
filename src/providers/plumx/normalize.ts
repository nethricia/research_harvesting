import { canonicalUrl, hostOf } from "../../util/normalise.js";
import { createHash } from "node:crypto";
import type { PlumxArtifact, PlumxEvidenceRow } from "./client.js";
import type { CountRow, MentionRow, ProviderRecordRow } from "../../state/models.js";

/**
 * Normalisation of PlumX payloads into canonical state rows (spec §8).
 * Pure functions only — no I/O, fully unit-testable.
 */

/** PlumX evidence group -> canonical source_type. */
export const GROUP_SOURCE_TYPE: Record<string, string> = {
  news: "news",
  blog: "blog",
  wikipedia: "wikipedia",
  policy_citation: "policy",
  patents: "patent",
  clinical_citation: "clinical_guideline",
};

/** PlumX count categories -> canonical count category (spec §8). */
export const CATEGORY_MAP: Record<string, string> = {
  capture: "capture",
  citation: "citation",
  mention: "mention",
  social_media: "social_media",
  socialMedia: "social_media",
  usage: "usage",
};

const COUNT_METRIC_CATEGORIES: Record<string, string> = {
  CITED_BY_COUNT: "citation",
  POLICY_CITED_BY_COUNT: "citation",
  PATENT_FAMILY_COUNT: "citation",
  CLINICAL_CITED_BY_COUNT: "citation",
  READER_COUNT: "capture",
  EXPORTS_SAVES: "capture",
  NEWS_COUNT: "mention",
  REFERENCE_COUNT: "mention",
  ALL_BLOG_COUNT: "mention",
  FACEBOOK_COUNT: "social_media",
  TWEET_COUNT: "social_media",
  ABSTRACT_VIEWS: "usage",
  LINK_OUTS: "usage",
  HTML_VIEWS: "usage",
  PDF_VIEWS: "usage",
};

export function categoryForCountType(countTypeName: string, fallbackCategory?: string): string {
  if (COUNT_METRIC_CATEGORIES[countTypeName]) return COUNT_METRIC_CATEGORIES[countTypeName];
  if (fallbackCategory && CATEGORY_MAP[fallbackCategory]) return CATEGORY_MAP[fallbackCategory];
  return "other";
}

/** "30 Nov 2026" -> "2026-11-30"; null when unparseable. */
export function parseRefreshDate(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(raw.trim());
  if (!m) return null;
  const months: Record<string, string> = {
    jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
    jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
  };
  const mon = months[m[2].toLowerCase()];
  if (!mon) return null;
  return `${m[3]}-${mon}-${m[1].padStart(2, "0")}`;
}

/** epoch ms -> ISO date string; null when missing. */
export function epochToIso(ms: number | undefined | null): string | null {
  if (ms == null || !Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export interface NormalizeArtifactInput {
  workId: number;
  recordId: number;
  idType: string;
  idValue: string;
  artifact: PlumxArtifact;
  fetchedAt: string;
  rawPath: string | null;
}

export interface NormalizeArtifactOutput {
  record: ProviderRecordRow;
  counts: CountRow[];
  /** Backfilled bibliographic data for the work row. */
  biblio: { title: string | null; journal: string | null; year: number | null; issn: string | null };
  /** Identifiers discovered inside the payload (pmid etc). */
  discoveredIds: Array<{ scheme: string; value: string }>;
}

export function normalizeArtifact(input: NormalizeArtifactInput): NormalizeArtifactOutput {
  const { workId, recordId, idType, idValue, artifact, fetchedAt, rawPath } = input;
  const biblio = artifact.bibliographic_data ?? {};
  const pubDate = biblio.publication_date ?? "";
  const year = /^\d{4}/.exec(pubDate) ? Number(pubDate.slice(0, 4)) : null;

  const record: ProviderRecordRow = {
    record_id: recordId,
    work_id: workId,
    provider: "plumx",
    matched_id_type: idType,
    matched_id_value: idValue,
    provider_record_id: artifact.id ?? null,
    title: biblio.artifact_title ?? null,
    journal: biblio.publication_title ?? null,
    year,
    as_of: parseRefreshDate(artifact.refresh_date),
    coverage_tier: "count",
    http_status: 200,
    fetched_at: fetchedAt,
    raw_path: rawPath,
  };

  const counts: CountRow[] = [];

  // 1. plum_print_counts: one row per category
  const printCounts = (artifact.plum_print_counts ?? {}) as Record<string, { total?: number; name?: string } | undefined>;
  for (const [rawCat, val] of Object.entries(printCounts)) {
    if (!val || typeof val.total !== "number") continue;
    counts.push({
      count_id: 0, // allocated by caller
      record_id: recordId,
      work_id: workId,
      provider: "plumx",
      category: CATEGORY_MAP[rawCat] ?? "other",
      metric: `PLUM_PRINT_${rawCat}`,
      source_name: null,
      source_uri: null,
      value: val.total,
      as_of: record.as_of,
      fetched_at: fetchedAt,
    });
  }

  // 2. sort_count: full breakdown category -> count_type -> sources[]
  const sortCount = (artifact.sort_count ?? {}) as Record<string, { count_types?: Array<{ name?: string; total?: number; sources?: Array<{ name?: string; total?: number; uri?: string }> }> }>;
  for (const [cat, catBody] of Object.entries(sortCount)) {
    for (const ct of catBody.count_types ?? []) {
      const metric = ct.name ?? "UNKNOWN";
      const category = categoryForCountType(metric, cat);
      if (ct.sources && ct.sources.length > 0) {
        for (const src of ct.sources) {
          counts.push({
            count_id: 0,
            record_id: recordId,
            work_id: workId,
            provider: "plumx",
            category,
            metric,
            source_name: src.name ?? null,
            source_uri: src.uri ?? null,
            value: src.total ?? 0,
            as_of: record.as_of,
            fetched_at: fetchedAt,
          });
        }
      } else {
        counts.push({
          count_id: 0,
          record_id: recordId,
          work_id: workId,
          provider: "plumx",
          category,
          metric,
          source_name: null,
          source_uri: null,
          value: ct.total ?? 0,
          as_of: record.as_of,
          fetched_at: fetchedAt,
        });
      }
    }
  }

  // 3. identifiers discovered inside the payload
  const discoveredIds: Array<{ scheme: string; value: string }> = [];
  const identifierMap = (artifact.identifier ?? {}) as Record<string, Array<{ link?: string; value?: string }>>;
  for (const [scheme, entries] of Object.entries(identifierMap)) {
    for (const e of entries ?? []) {
      if (!e?.value) continue;
      if (scheme === "doi") {
        const doi = canonicalDoiValue(e.value);
        if (doi) discoveredIds.push({ scheme: "doi", value: doi });
      } else if (scheme === "pmid") {
        const pmid = /^\d+$/.test(e.value) ? e.value : null;
        if (pmid) discoveredIds.push({ scheme: "pmid", value: pmid });
      }
      // url_id entries are links, not stable identifiers — skipped on purpose
    }
  }

  return {
    record,
    counts,
    biblio: { title: biblio.artifact_title ?? null, journal: biblio.publication_title ?? null, year, issn: biblio.issn ?? null },
    discoveredIds,
  };
}

function canonicalDoiValue(raw: string): string | null {
  // "http://doi.org/10.x/y" -> "10.x/y"
  const stripped = raw.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
  const trimmed = stripped.trim().toLowerCase().replace(/\.+$/, "");
  return /^10\.\d{4,9}\//.test(trimmed) ? trimmed : null;
}

export interface NormalizeEvidenceInput {
  workId: number;
  recordId: number;
  group: string;
  rows: PlumxEvidenceRow[];
  fetchedAt: string;
  nextMentionId: () => number;
}

/** Convert one evidence group's rows into canonical MentionRow rows. */
export function normalizeEvidenceRows(input: NormalizeEvidenceInput): { mentions: MentionRow[]; duplicateKeys: string[] } {
  const { workId, recordId, group, rows, fetchedAt, nextMentionId } = input;
  const sourceType = GROUP_SOURCE_TYPE[group] ?? "other";
  const mentions: MentionRow[] = [];
  const seen = new Set<string>();
  const duplicateKeys: string[] = [];

  for (const row of rows) {
    if (!row?.id) continue;
    if (seen.has(row.id)) {
      duplicateKeys.push(row.id);
      continue;
    }
    seen.add(row.id);

    const title = row.title?.label ?? null;
    const titleLink = row.title?.link && row.title.link !== "" ? row.title.link : null;
    const outlet = row.source?.label ?? null;
    const outletLink = row.source?.link ?? null;
    // url is the mention's own link only — the outlet's homepage link is not
    // the mention and would be misleading (spec: news rows often lack a URL).
    const url = titleLink;
    const canonical = canonicalUrl(url);
    const outletDomain = hostOf(canonical ?? outletLink ?? "");

    mentions.push({
      mention_id: nextMentionId(),
      provider: "plumx",
      record_id: recordId,
      work_id: workId,
      source_type: sourceType,
      source_subtype: group,
      title,
      url,
      url_canonical: canonicalUrl(url),
      outlet,
      outlet_domain: outletDomain,
      snippet: row.snippet ?? null,
      posted_at: epochToIso(row.create_date),
      provider_mention_id: row.id,
      fetched_at: fetchedAt,
    });
  }

  return { mentions, duplicateKeys };
}

/** Stable fallback id when a PlumX evidence row lacks a UUID (spec §7.1). */
export function fallbackMentionId(group: string, row: PlumxEvidenceRow): string {
  const parts = [
    "plumx",
    group,
    row.title?.link ?? "",
    row.source?.label ?? "",
    String(row.create_date ?? ""),
    row.title?.label ?? "",
  ];
  return createHash("sha256").update(parts.join("|")).digest("hex");
}
