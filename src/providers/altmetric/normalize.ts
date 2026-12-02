import { canonicalUrl, hostOf, normaliseDoi } from "../../util/normalise.js";
import { createHash } from "node:crypto";
import type { AltmetricCounts } from "./client.js";
import type { CountRow, MentionRow } from "../../state/models.js";

/**
 * Normalisation of Altmetric payloads into canonical rows (spec §8).
 * Pure functions.
 */

const SOURCE_TYPE_MAP: Record<string, string> = {
  news: "news",
  blogs: "blog",
  policy: "policy",
  wikipedia: "wikipedia",
  reddit: "reddit",
  peer_reviews: "peer_review",
  f1000: "peer_review",
  patent: "patent",
  guideline: "clinical_guideline",
  twitter: "social",
  facebook: "social",
  linkedin: "social",
  bluesky: "social",
  weibo: "social",
  pinterest: "social",
  googleplus: "social",
  video: "video",
  podcasts: "podcast",
  "q&a": "qa",
  misc: "other",
  book_reviews: "other",
  syllabi: "other",
  seminars: "other",
};

/** cited_by_* count field -> canonical category (or null to skip). */
const COUNT_FIELD_CATEGORY: Record<string, string | null> = {
  cited_by_msm_count: "mention",
  cited_by_feeds_count: "mention",
  cited_by_policies_count: "citation",
  cited_by_wikipedia_count: "mention",
  cited_by_patents_count: "citation",
  cited_by_peer_review_sites_count: "mention",
  cited_by_fbwalls_count: "social_media",
  cited_by_rdts_count: "social",
  cited_by_tweeters_count: "social",
  cited_by_linkedin_count: "social",
  cited_by_bluesky_count: "social",
  cited_by_videos_count: "video",
  cited_by_podcasts_count: "podcast",
  "cited_by_q&a_count": "qa",
  cited_by_misc_count: "other",
  cited_by_accounts_count: null, // aggregate across sources; skip (score covers it)
  cited_by_posts_count: null,
};

/** Stable mention id (Altmetric posts have no UUID). */
export function altmetricMentionId(type: string, post: Record<string, unknown>): string {
  const parts = [
    "altmetric",
    type,
    String(post.url ?? ""),
    String(post.posted_on ?? ""),
    String(post.title ?? ""),
  ];
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

function postedOnToIso(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "number") return new Date(v * 1000).toISOString();
  const s = String(v);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export interface NormalizeCountsInput {
  workId: number;
  recordId: number;
  counts: AltmetricCounts;
  fetchedAt: string;
}

export function normalizeAltmetricCounts(input: NormalizeCountsInput): CountRow[] {
  const { workId, recordId, counts, fetchedAt } = input;
  const rows: CountRow[] = [];
  const push = (category: string, metric: string, value: number, sourceName: string | null = null) => {
    rows.push({
      count_id: 0,
      record_id: recordId,
      work_id: workId,
      provider: "altmetric",
      category,
      metric,
      source_name: sourceName,
      source_uri: null,
      value,
      as_of: null, // Altmetric has no per-record as-of; fetched_at is the observation time
      fetched_at: fetchedAt,
    });
  };

  if (typeof counts.score === "number") push("attention", "ATTENTION_SCORE", counts.score);
  if (typeof counts.readers_count === "number") push("capture", "READERS_COUNT", counts.readers_count, "Mendeley");
  for (const [field, category] of Object.entries(COUNT_FIELD_CATEGORY)) {
    const v = (counts as Record<string, unknown>)[field];
    if (category && typeof v === "number" && v > 0) push(category, field, v);
  }
  return rows;
}

export interface NormalizePostsInput {
  workId: number;
  recordId: number;
  posts: Record<string, Array<Record<string, unknown>> | undefined>;
  fetchedAt: string;
  nextMentionId: () => number;
}

export function normalizeAltmetricPosts(input: NormalizePostsInput): MentionRow[] {
  const { workId, recordId, posts: rawPosts, fetchedAt, nextMentionId } = input;
  const mentions: MentionRow[] = [];
  // The fetch response nests the source map under a top-level "posts" key;
  // accept both that shape and a bare { sourceType: [...] } map.
  const nested = (rawPosts as Record<string, unknown>)?.posts;
  const sourceMap = (nested && typeof nested === "object" && !Array.isArray(nested)
    ? nested
    : rawPosts) as Record<string, Array<Record<string, unknown>> | undefined>;
  for (const [type, list] of Object.entries(sourceMap)) {
    if (!Array.isArray(list)) continue; // e.g. the top-level "counts" object
    for (const post of list) {
      const url = typeof post.url === "string" && post.url !== "" ? post.url : null;
      const pageUrl = typeof post.page_url === "string" && post.page_url !== "" ? post.page_url : null;
      const link = url ?? pageUrl;
      const author = (post.author ?? {}) as { name?: string; url?: string };
      mentions.push({
        mention_id: nextMentionId(),
        provider: "altmetric",
        record_id: recordId,
        work_id: workId,
        source_type: SOURCE_TYPE_MAP[type] ?? "other",
        source_subtype: type,
        title: typeof post.title === "string" ? post.title : null,
        url: link,
        url_canonical: canonicalUrl(link),
        outlet: author.name ?? null,
        outlet_domain: hostOf(link ?? ""),
        snippet: typeof post.summary === "string" ? post.summary : null,
        posted_at: postedOnToIso(post.posted_on),
        provider_mention_id: altmetricMentionId(type, post),
        fetched_at: fetchedAt,
      });
    }
  }
  return mentions;
}

/** DOI from an Altmetric counts payload (already canonical form). */
export function doiFromCounts(counts: AltmetricCounts): string | null {
  return counts.doi ? normaliseDoi(counts.doi) : null;
}
