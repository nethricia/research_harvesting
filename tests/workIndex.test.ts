import { describe, expect, it } from "vitest";
import { WorkIndex, type WorkCandidate } from "../src/pipeline/workIndex.js";
import { normaliseDoi } from "../src/util/normalise.js";

let nextId = 100;
const alloc = () => ++nextId;
const now = "2026-12-02T00:00:00Z";

function cand(partial: Partial<WorkCandidate>): WorkCandidate {
  return { source: "scopus", ...partial };
}

describe("WorkIndex.upsert", () => {
  it("creates a new work and indexes its identifiers", () => {
    const ix = new WorkIndex();
    const res = ix.upsert(cand({ doi: normaliseDoi("10.1/A"), eid: "2-s2.0-111" }), alloc, now);
    expect(res.created).toBe(true);
    expect(res.matchedScheme).toBeNull();
    expect(ix.workCount()).toBe(1);
    expect(ix.hasIdentifier("doi", "10.1/a")).toBe(true);
    expect(ix.hasIdentifier("scopus_eid", "2-s2.0-111")).toBe(true);
  });

  it("matches on DOI regardless of source formatting", () => {
    const ix = new WorkIndex();
    const first = ix.upsert(cand({ doi: "10.1038/nature14539", title: "Deep learning" }), alloc, now);
    const second = ix.upsert(cand({ doi: "https://doi.org/10.1038/Nature14539", source: "orcid", title: "Deep Learning (ORCID variant)" }), alloc, now);
    expect(second.workId).toBe(first.workId);
    expect(second.created).toBe(false);
    expect(second.matchedScheme).toBe("doi");
    expect(ix.workCount()).toBe(1);
  });

  it("falls back to PMID then EID when no DOI", () => {
    const ix = new WorkIndex();
    const a = ix.upsert(cand({ pmid: "26017442" }), alloc, now);
    const b = ix.upsert(cand({ pmid: "26017442", eid: "2-s2.0-222" }), alloc, now);
    expect(b.workId).toBe(a.workId);
    const c = ix.upsert(cand({ eid: "2-s2.0-222" }), alloc, now);
    expect(c.workId).toBe(a.workId);
    expect(c.matchedScheme).toBe("scopus_eid");
  });

  it("merges ORCID metadata into blanks but Scopus metadata wins", () => {
    const ix = new WorkIndex();
    // Scopus first: curated values
    ix.upsert(cand({ doi: "10.1/B", title: "Scopus Title", journal: "Scopus Journal", year: 2020, type: "article" }), alloc, now);
    // ORCID variant: should not override
    const res = ix.upsert(cand({ doi: "10.1/b", title: "ORCID Title", journal: "ORCID Journal", year: 2021, type: "preprint", source: "orcid" }), alloc, now);
    expect(res.created).toBe(false);
    const rows = ix.rows();
    expect(rows[0].title).toBe("Scopus Title");
    expect(rows[0].journal).toBe("Scopus Journal");
    expect(rows[0].year).toBe(2020);
    expect(rows[0].type).toBe("article");
  });

  it("fills blanks from ORCID when Scopus has not been seen", () => {
    const ix = new WorkIndex();
    ix.upsert(cand({ doi: "10.1/C", source: "orcid", title: "ORCID only", year: 2019 }), alloc, now);
    ix.upsert(cand({ doi: "10.1/c" }), alloc, now); // Scopus entry without metadata
    const rows = ix.rows();
    expect(rows[0].title).toBe("ORCID only");
    expect(rows[0].year).toBe(2019);
  });

  it("reports identifier conflicts instead of silently merging", () => {
    const ix = new WorkIndex();
    ix.upsert(cand({ doi: "10.1/D", pmid: "111" }), alloc, now); // work A
    ix.upsert(cand({ doi: "10.2/E", pmid: "222" }), alloc, now); // work B
    const res = ix.upsert(cand({ doi: "10.1/d", pmid: "222" }), alloc, now); // doi→A but pmid→B
    expect(res.workId).toBe(ix.rows()[0].work_id); // DOI match wins
    expect(res.matchedScheme).toBe("doi");
    expect(res.conflicts).toContain("pmid:222");
    // the conflicting identifier still points at work B, not silently moved
    expect(ix.find({ pmid: "222" })?.workId).toBe(ix.rows()[1].work_id);
  });

  it("does not create a work when only identifiers conflict", () => {
    const ix = new WorkIndex();
    ix.upsert(cand({ doi: "10.1/F" }), alloc, now);
    const before = ix.workCount();
    ix.upsert(cand({ eid: "2-s2.0-777", pmid: "111" }), alloc, now);
    // a later candidate whose PMID already belongs to another work via DOI merge
    const res = ix.upsert(cand({ doi: "10.1/f", pmid: "999999" }), alloc, now);
    expect(res.conflicts).toEqual([]);
    expect(ix.workCount()).toBe(before + 1);
  });

  it("reloads from prior state without duplicating ids", () => {
    const ix1 = new WorkIndex();
    ix1.upsert(cand({ doi: "10.1/G", title: "T1" }), alloc, now);
    const ix2 = new WorkIndex(ix1.rows(), ix1.identifierRows());
    const res = ix2.upsert(cand({ doi: "10.1/g", source: "orcid" }), alloc, now);
    expect(res.created).toBe(false);
    expect(ix2.workCount()).toBe(1);
  });
});
