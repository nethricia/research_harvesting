import fs from "node:fs";
import type { Config } from "../config.js";
import type { Paths } from "../fs/paths.js";
import { StateStore } from "../fs/state.js";
import { appendJsonl } from "../fs/jsonl.js";
import { HttpClient } from "../http/client.js";
import { OrcidClient, doisFromWork, titleFromWork, yearFromWork, type OrcidWorkSummary } from "../providers/orcid/client.js";
import { ScopusClient, docToCandidate } from "../providers/scopus/client.js";
import { normaliseDoi } from "../util/normalise.js";
import { say } from "../util/log.js";
import type { AuthorRow, DiscoveryRow, WorkAuthorRow } from "../state/models.js";
import { WorkIndex, type WorkCandidate } from "./workIndex.js";

export interface WorksOptions {
  author?: string; // author_key or "all"
  documentTypes?: string;
}

export interface AuthorSummary {
  author_key: string;
  orcid_works: number;
  scopus_docs: number;
  merged: number;
  new_works: number;
  no_identifier: number;
  errors: string[];
}

const SCOPUS_TYPE_MAP: Record<string, string> = {
  article: "article",
  "Article": "article",
  "Review": "review",
  "Chapter": "book_chapter",
  "Book": "book",
  "Conference Paper": "conference_paper",
  "Letter": "letter",
  "Note": "note",
  "Erratum": "erratum",
  "Editorial": "editorial",
  "Short Survey": "short_survey",
  "Book Review": "book_review",
  "Conference Review": "conference_review",
  "Data Paper": "dataset",
  "Business Article": "business_article",
  "Abstract Report": "abstract_report",
  "Press Release": "press_release",
};

/** ORCID work-type -> client-side filter per DOCUMENT_TYPES config. */
function orcidTypeAllowed(type: string | undefined, documentTypes: string): boolean {
  if (documentTypes === "all") return true;
  const allowed = new Set<string>(["journal-article"]);
  if (documentTypes.includes("review")) allowed.add("review");
  return type ? allowed.has(type) : false;
}

export async function runWorks(paths: Paths, store: StateStore, cfg: Config, opts: WorksOptions): Promise<AuthorSummary[]> {
  const authors = store.replay<AuthorRow>("authors.jsonl").rows;
  if (authors.length === 0) throw new Error("no authors in state — run `harvest manifest` first");

  const selected = opts.author && opts.author !== "all"
    ? authors.filter((a) => a.author_key === opts.author)
    : authors;
  if (selected.length === 0) throw new Error(`author "${opts.author}" not found in state`);

  const documentTypes = opts.documentTypes ?? cfg.DOCUMENT_TYPES;
  const now = new Date().toISOString();

  // Load existing state into the merge index.
  const existingWorks = store.replay<import("../state/models.js").WorkRow>("works.jsonl").rows;
  const existingIds = store.replay<import("../state/models.js").IdentifierRow>("identifiers.jsonl").rows;
  const index = new WorkIndex(existingWorks, existingIds);
  const existingLinks = new Map<string, WorkAuthorRow>();
  for (const l of store.replay<WorkAuthorRow>("work_authors.jsonl").rows) {
    existingLinks.set(`${l.work_id}:${l.author_id}`, l);
  }

  const http = new HttpClient({
    userAgent: cfg.USER_AGENT,
    minDelayMs: cfg.SCOPUS_DELAY_MS,
    jitterMs: cfg.HTTP_JITTER_MS,
    restEvery: cfg.HTTP_REST_EVERY,
    restMs: cfg.HTTP_REST_MS,
    restJitterMs: cfg.HTTP_REST_JITTER_MS,
  });
  const scopus = new ScopusClient({ apiKey: cfg.ELS_API_KEY || undefined, instToken: cfg.ELS_INST_TOKEN || undefined, http });
  const orcid = new OrcidClient(http);

  let newWorksTotal = 0;
  const summaries: AuthorSummary[] = [];

  for (const author of selected) {
    const summary: AuthorSummary = {
      author_key: author.author_key,
      orcid_works: 0,
      scopus_docs: 0,
      merged: 0,
      new_works: 0,
      no_identifier: 0,
      errors: [],
    };
    const candidates: WorkCandidate[] = [];

    // 1. ORCID works (client-side type filter; DOI-bearing only)
    if (author.orcid) {
      try {
        const res = await orcid.works(author.orcid);
        for (const w of res.works as OrcidWorkSummary[]) {
          const type = w.type ?? undefined;
          if (!orcidTypeAllowed(type, documentTypes)) continue;
          const dois = doisFromWork(w).map(normaliseDoi).filter((d): d is string => d !== null);
          if (dois.length === 0) continue; // ORCID works without DOI cannot be merged reliably
          summary.orcid_works++;
          candidates.push({
            doi: dois[0],
            title: titleFromWork(w),
            year: yearFromWork(w),
            journal: w["journal-title"]?.value ?? null,
            type: type ?? null,
            source: "orcid",
          });
        }
      } catch (err) {
        summary.errors.push(`orcid: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 2. Scopus documents by AU-ID
    if (author.scopus_author_id) {
      if (!cfg.ELS_API_KEY) {
        summary.errors.push("scopus: ELS_API_KEY not configured");
      } else {
        try {
          const res = await scopus.docsByAuthorId(author.scopus_author_id, documentTypes);
          summary.scopus_docs = res.totalResults;
          for (const doc of res.entries) {
            const c = docToCandidate(doc);
            candidates.push({
              doi: normaliseDoi(c.doi),
              pmid: c.pmid,
              eid: c.eid,
              title: c.title,
              journal: c.journal,
              year: c.year,
              type: SCOPUS_TYPE_MAP[c.type ?? ""] ?? c.type,
              source: "scopus",
            });
          }
        } catch (err) {
          summary.errors.push(`scopus: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // 3. Merge into the index, allocate ids, link authors
    let mergedForAuthor = 0;
    let newForAuthor = 0;
    for (const c of candidates) {
      const hasId = Boolean(c.doi || c.pmid || c.eid);
      if (!hasId) {
        summary.no_identifier++;
        continue;
      }
      const before = index.workCount();
      const res = index.upsert(c, () => store.nextId("work"), now);
      if (res.created) newForAuthor++;
      if (res.matchedScheme) mergedForAuthor++;
      newWorksTotal += index.workCount() - before;

      const linkKey = `${res.workId}:${author.author_id}`;
      if (!existingLinks.has(linkKey)) {
        const link: WorkAuthorRow = {
          work_id: res.workId,
          author_id: author.author_id,
          author_key: author.author_key,
          position: c.position ?? null,
          source: c.source,
          created_at: now,
        };
        existingLinks.set(linkKey, link);
        appendJsonl(paths.stateFile("work_authors.jsonl"), link);
      }
    }

    const discovery: DiscoveryRow = {
      author_key: author.author_key,
      works_found: candidates.length,
      new_works: newForAuthor,
      orcid_works: summary.orcid_works,
      scopus_docs: summary.scopus_docs,
      no_identifier: summary.no_identifier,
      updated_at: now,
    };
    appendJsonl(paths.stateFile("discovery.jsonl"), discovery);
    appendJsonl(paths.stateFile("runs.jsonl"), {
      run_id: store.nextId("run"),
      provider: "discovery",
      author_key: author.author_key,
      started_at: now,
      finished_at: new Date().toISOString(),
      status: summary.errors.length > 0 ? "partial" : "ok",
      requests: summary.orcid_works > 0 ? 1 : 0 + (summary.scopus_docs > 0 ? Math.ceil(summary.scopus_docs / 200) : 0),
      errors: summary.errors.length,
      notes: `works_found=${candidates.length} new=${newForAuthor}`,
    });

    const msg =
      `${author.author_key}: orcid=${summary.orcid_works} scopus=${summary.scopus_docs} ` +
      `new=${newForAuthor} merged=${mergedForAuthor} no-id=${summary.no_identifier}` +
      (summary.errors.length > 0 ? ` errors=${summary.errors.join("; ")}` : "");
    say(msg);
    summaries.push(summary);
  }

  // Persist merged index (atomic full rewrite — works/identifiers are derived state).
  fs.mkdirSync(paths.state, { recursive: true });
  writeAtomically(paths.stateFile("works.jsonl"), index.rows());
  writeAtomically(paths.stateFile("identifiers.jsonl"), index.identifierRows());

  say("");
  say(`works total: ${index.workCount()} (${newWorksTotal} new this run)`);
  return summaries;
}

function writeAtomically(file: string, rows: unknown[]): void {
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length > 0 ? "\n" : ""), "utf8");
  fs.renameSync(tmp, file);
}
