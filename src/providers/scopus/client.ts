import { HttpClient, parseJson, type HttpResult } from "../../http/client.js";

/**
 * Scopus APIs (identity/works discovery).
 *  Author search: GET /content/search/author?query=ORCID(…)   (5k/week)
 *  Documents:     GET /content/search/scopus?query=AU-ID(n)…  (20k/week, cursor)
 */

const BASE = "https://api.elsevier.com";

export interface ScopusAuthorEntry {
  "dc:identifier"?: string; // "AUTHOR_ID:57214272235"
  eid?: string;
  "preferred-name"?: { "given-name"?: string; surname?: string; "full-name"?: string };
  orcid?: string;
  [key: string]: unknown;
}

export interface ScopusDocEntry {
  "dc:identifier"?: string; // "SCOPUS_ID:85045740431"
  eid?: string;
  "dc:title"?: string;
  "prism:doi"?: string;
  "prism:publicationName"?: string;
  "prism:coverDate"?: string;
  subtypeDescription?: string;
  "pubmed-id"?: string;
  "citedby-count"?: string;
  [key: string]: unknown;
}

/** Map a raw Scopus document entry to a work candidate (pure). */
export function docToCandidate(doc: ScopusDocEntry): {
  doi: string | null;
  pmid: string | null;
  eid: string | null;
  title: string | null;
  journal: string | null;
  year: number | null;
  type: string | null;
} {
  const eid = doc.eid ?? null;
  const doi = doc["prism:doi"] ?? null;
  const pmid = doc["pubmed-id"] ?? null;
  const title = doc["dc:title"] ?? null;
  const journal = doc["prism:publicationName"] ?? null;
  const cover = doc["prism:coverDate"] ?? "";
  const year = /^\d{4}/.exec(cover) ? Number(cover.slice(0, 4)) : null;
  const type = doc.subtypeDescription ?? null;
  return { doi, pmid, eid, title, journal, year, type };
}

export interface ScopusSearchResult<T> {
  totalResults: number;
  cursor?: string;
  entries: T[];
}

export class ScopusClient {
  /** Raw response of the most recent request (for fixture capture). */
  lastRaw: HttpResult | null = null;

  constructor(
    private readonly opts: { apiKey?: string; instToken?: string; http: HttpClient }
  ) {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = { accept: "application/json" };
    if (this.opts.apiKey) h["x-els-apikey"] = this.opts.apiKey;
    if (this.opts.instToken) h["x-els-insttoken"] = this.opts.instToken;
    return h;
  }

  private async search<T>(path: string, params: URLSearchParams): Promise<ScopusSearchResult<T>> {
    if (!this.opts.apiKey) throw new Error("Scopus API key is not configured (ELS_API_KEY)");
    const url = `${BASE}${path}?${params.toString()}`;
    const res = await this.opts.http.get(url, this.headers());
    this.lastRaw = res;
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Scopus rejected credentials (HTTP ${res.status}). Check ELS_API_KEY / ELS_INST_TOKEN and entitlements.`);
    }
    if (res.status === 429) throw new Error("Scopus quota exceeded (429). Check X-RateLimit headers.");
    if (!res.ok) throw new Error(`Scopus HTTP ${res.status}: ${res.text.slice(0, 200)}`);
    const body = parseJson<{
      "search-results"?: {
        "opensearch:totalResults"?: string;
        cursor?: { "@next"?: string };
        entry?: T[];
      };
    }>(res);
    const sr = body["search-results"] ?? {};
    return {
      totalResults: Number(sr["opensearch:totalResults"] ?? 0),
      cursor: sr.cursor?.["@next"],
      entries: sr.entry ?? [],
    };
  }

  /** Resolve a Scopus author profile by ORCID iD. */
  async authorByOrcid(orcid: string): Promise<ScopusSearchResult<ScopusAuthorEntry>> {
    const params = new URLSearchParams({ query: `ORCID(${orcid})`, httpAccept: "application/json" });
    return this.search<ScopusAuthorEntry>("/content/search/author", params);
  }

  /**
   * Documents for an author with a document-type filter, following cursor
   * pagination until the full result set is retrieved (cap 100 pages).
   * documentTypes: "article" | "article,review" | "all"
   */
  async docsByAuthorId(authorId: string, documentTypes: string = "article"): Promise<ScopusSearchResult<ScopusDocEntry>> {
    const doctype = doctypeFilter(documentTypes);
    const query = doctype ? `AU-ID(${authorId}) AND (${doctype})` : `AU-ID(${authorId})`;
    const entries: ScopusDocEntry[] = [];
    let total = 0;
    let cursor = "*";
    let pages = 0;
    do {
      const params = new URLSearchParams({
        query,
        view: "STANDARD",
        count: "200",
        cursor,
        httpAccept: "application/json",
      });
      const res = await this.search<ScopusDocEntry>("/content/search/scopus", params);
      total = res.totalResults;
      entries.push(...res.entries);
      cursor = res.cursor ?? "";
      pages++;
    } while (cursor && cursor !== "*" && entries.length < total && pages < 100);
    return { totalResults: total, cursor: undefined, entries };
  }
}

export function authorIdFromEntry(entry: ScopusAuthorEntry): string | null {
  const ident = entry["dc:identifier"];
  if (!ident) return null;
  const m = /AUTHOR_ID:(\d+)/.exec(ident);
  return m ? m[1] : null;
}

/**
 * Map the DOCUMENT_TYPES config to a Scopus filter.
 *   article        -> DOCTYPE(ar) OR PUBSTAGE(aip)
 *   article,review -> DOCTYPE(ar) OR DOCTYPE(re) OR PUBSTAGE(aip)
 *   all            -> "" (no filter)
 */
export function doctypeFilter(documentTypes: string): string {
  if (documentTypes === "all") return "";
  const codes: string[] = [];
  if (documentTypes.includes("article")) codes.push("DOCTYPE(ar)");
  if (documentTypes.includes("review")) codes.push("DOCTYPE(re)");
  if (codes.length === 0) return "";
  return [...codes, "PUBSTAGE(aip)"].join(" OR ");
}
