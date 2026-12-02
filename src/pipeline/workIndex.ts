import { normaliseDoi } from "../util/normalise.js";
import type { IdentifierRow, WorkRow } from "../state/models.js";

/**
 * Pure in-memory merge index for works and identifiers.
 * Match precedence: DOI -> PMID -> Scopus EID. Title+year is review-only and
 * never used for automatic merging (spec §6).
 */

export interface WorkCandidate {
  doi?: string | null; // already normalised
  pmid?: string | null;
  eid?: string | null; // 2-s2.0-…
  title?: string | null;
  journal?: string | null;
  year?: number | null;
  type?: string | null;
  source: "scopus" | "orcid";
  position?: number | null;
}

export interface UpsertResult {
  workId: number;
  created: boolean;
  matchedScheme: string | null;
  /** Identifiers that pointed at a different work and were therefore not applied. */
  conflicts: string[];
}

export class WorkIndex {
  private works = new Map<number, WorkRow>();
  private identifiers = new Map<string, IdentifierRow>();
  private byDoi = new Map<string, number>();
  private byPmid = new Map<string, number>();
  private byEid = new Map<string, number>();

  constructor(works: WorkRow[] = [], identifiers: IdentifierRow[] = []) {
    for (const w of works) this.works.set(w.work_id, w);
    for (const id of identifiers) this.addIdentifier(id);
  }

  private addIdentifier(id: IdentifierRow): void {
    const key = `${id.scheme}:${id.value}`;
    if (this.identifiers.has(key)) return;
    this.identifiers.set(key, id);
    if (id.scheme === "doi") this.byDoi.set(id.value, id.work_id);
    else if (id.scheme === "pmid") this.byPmid.set(id.value, id.work_id);
    else if (id.scheme === "scopus_eid") this.byEid.set(id.value, id.work_id);
  }

  find(c: Pick<WorkCandidate, "doi" | "pmid" | "eid">): { workId: number; scheme: string } | null {
    if (c.doi && this.byDoi.has(c.doi)) return { workId: this.byDoi.get(c.doi)!, scheme: "doi" };
    if (c.pmid && this.byPmid.has(c.pmid)) return { workId: this.byPmid.get(c.pmid)!, scheme: "pmid" };
    if (c.eid && this.byEid.has(c.eid)) return { workId: this.byEid.get(c.eid)!, scheme: "scopus_eid" };
    return null;
  }

  upsert(raw: WorkCandidate, allocateId: () => number, now: string): UpsertResult {
    // Normalise defensively: callers should pre-normalise, but a raw DOI from a
    // provider payload must never split a work into two.
    const c: WorkCandidate = { ...raw, doi: normaliseDoi(raw.doi ?? null) };
    const found = this.find(c);
    const conflicts: string[] = [];
    let workId: number;
    let created = false;

    if (found) {
      workId = found.workId;
    } else {
      workId = allocateId();
      created = true;
      this.works.set(workId, {
        work_id: workId,
        title: c.title ?? null,
        journal: c.journal ?? null,
        year: c.year ?? null,
        type: c.type ?? null,
        created_at: now,
        updated_at: now,
      });
    }

    // Merge identifiers. Any identifier already pointing at a different work is
    // a conflict: the DOI match wins, the conflicting identifier is skipped.
    const candidates: Array<[string, string | null | undefined]> = [
      ["doi", c.doi],
      ["pmid", c.pmid],
      ["scopus_eid", c.eid],
    ];
    for (const [scheme, value] of candidates) {
      if (!value) continue;
      const key = `${scheme}:${value}`;
      const existing = this.identifiers.get(key);
      if (existing) {
        if (existing.work_id !== workId) conflicts.push(key);
        continue;
      }
      this.addIdentifier({ work_id: workId, scheme, value, source: c.source, confidence: 1 });
    }

    if (!created) {
      const w = this.works.get(workId)!;
      let changed = false;
      // Scopus metadata is curated: it wins when present. Otherwise fill blanks.
      const preferScopus = c.source === "scopus";
      if (c.title && (preferScopus || !w.title)) { w.title = c.title; changed = true; }
      if (c.journal && (preferScopus || !w.journal)) { w.journal = c.journal; changed = true; }
      if (c.year != null && (preferScopus || w.year == null)) { w.year = c.year; changed = true; }
      if (c.type && (preferScopus || !w.type)) { w.type = c.type; changed = true; }
      if (changed) w.updated_at = now;
    }

    return { workId, created, matchedScheme: found?.scheme ?? null, conflicts };
  }

  rows(): WorkRow[] {
    return [...this.works.values()].sort((a, b) => a.work_id - b.work_id);
  }

  identifierRows(): IdentifierRow[] {
    return [...this.identifiers.values()].sort(
      (a, b) => a.work_id - b.work_id || a.scheme.localeCompare(b.scheme) || a.value.localeCompare(b.value)
    );
  }

  hasIdentifier(scheme: string, value: string): boolean {
    return this.identifiers.has(`${scheme}:${value}`);
  }

  workCount(): number {
    return this.works.size;
  }
}
