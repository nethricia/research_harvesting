import type { CountRow, MentionRow, WorkRow } from "../state/models.js";
import type { StateData } from "./loadState.js";

/**
 * Pure per-work coverage row builder (spec §11 coverage.csv).
 * Shared by `harvest export` (Coverage table) and `harvest coverage` so the
 * two outputs cannot drift.
 */

export interface CoverageRow {
  work_id: number;
  doi: string | null;
  title: string | null;
  author_keys: string;
  has_doi: boolean;
  has_pmid: boolean;
  plumx_tier: string;
  plumx_groups: string | null;
  plumx_mentions: number;
  altmetric_tier: string;
  altmetric_mentions: number;
  dimensions_tier: string;
  total_mentions: number;
  last_fetched: string | null;
}

interface WorkCoverageCtx {
  mentionsByWork: Map<number, MentionRow[]>;
  countsByWork: Map<number, CountRow[]>;
  idsByWork: Map<number, Map<string, string>>;
  linksByWork: Map<number, string[]>;
}

export function buildCoverage(state: StateData): CoverageRow[] {
  const ctx: WorkCoverageCtx = {
    mentionsByWork: groupByWork(state.mentions),
    countsByWork: groupByWork(state.counts),
    idsByWork: groupIdentifiers(state.identifiers),
    linksByWork: groupLinks(state.workAuthors),
  };
  return state.works.map((work) => coverageRow(work, ctx));
}

function groupByWork<T extends { work_id: number }>(rows: T[]): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    const list = map.get(row.work_id) ?? [];
    list.push(row);
    map.set(row.work_id, list);
  }
  return map;
}

function groupIdentifiers(rows: StateData["identifiers"]): Map<number, Map<string, string>> {
  const map = new Map<number, Map<string, string>>();
  for (const id of rows) {
    const schemes = map.get(id.work_id) ?? new Map<string, string>();
    if (!schemes.has(id.scheme)) schemes.set(id.scheme, id.value);
    map.set(id.work_id, schemes);
  }
  return map;
}

function groupLinks(rows: StateData["workAuthors"]): Map<number, string[]> {
  const map = new Map<number, string[]>();
  for (const l of rows) {
    const list = map.get(l.work_id) ?? [];
    if (!list.includes(l.author_key)) list.push(l.author_key);
    map.set(l.work_id, list);
  }
  return map;
}

function coverageRow(work: WorkRow, ctx: WorkCoverageCtx): CoverageRow {
  const workMentions = ctx.mentionsByWork.get(work.work_id) ?? [];
  const workCounts = ctx.countsByWork.get(work.work_id) ?? [];
  const ids = ctx.idsByWork.get(work.work_id) ?? new Map<string, string>();

  const plumxMentions = workMentions.filter((m) => m.provider === "plumx");
  const altmetricMentions = workMentions.filter((m) => m.provider === "altmetric");
  const plumxGroups = [...new Set(plumxMentions.map((m) => m.source_subtype).filter((g): g is string => g != null))].sort();
  const hasCounts = (provider: string) => workCounts.some((c) => c.provider === provider);
  const tierFor = (provider: string): "mention" | "count" | "none" => {
    if (provider === "dimensions") return hasCounts(provider) ? "count" : "none";
    const mentions = provider === "plumx" ? plumxMentions : altmetricMentions;
    return mentions.length > 0 ? "mention" : hasCounts(provider) ? "count" : "none";
  };

  const lastFetched =
    [...workMentions.map((m) => m.fetched_at), ...workCounts.map((c) => c.fetched_at)].sort().at(-1) ?? null;

  return {
    work_id: work.work_id,
    doi: ids.get("doi") ?? null,
    title: work.title,
    author_keys: (ctx.linksByWork.get(work.work_id) ?? []).join(";"),
    has_doi: ids.has("doi"),
    has_pmid: ids.has("pmid"),
    plumx_tier: tierFor("plumx"),
    plumx_groups: plumxGroups.join(";") || null,
    plumx_mentions: plumxMentions.length,
    altmetric_tier: tierFor("altmetric"),
    altmetric_mentions: altmetricMentions.length,
    dimensions_tier: tierFor("dimensions"),
    total_mentions: plumxMentions.length + altmetricMentions.length,
    last_fetched: lastFetched,
  };
}
