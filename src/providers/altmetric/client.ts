import { HttpClient, parseJson, type HttpResult } from "../../http/client.js";

/**
 * Altmetric Details Page API (v1).
 *  Counts: GET https://api.altmetric.com/v1/{type}/{value}?key=…
 *  Fetch:  GET https://api.altmetric.com/v1/fetch/{type}/{value}?key=…
 *
 * The `fetch` endpoint is only available on the Full Access tier; a 403 there
 * means the key is Counts-only and the caller should fall back for the whole run.
 */

export type AltmetricIdType = "doi" | "pmid" | "arxiv" | "dimensions_publication_id" | "isbn" | "uri";

export interface AltmetricCounts {
  altmetric_id?: number;
  score?: number;
  doi?: string;
  pmid?: string;
  title?: string;
  published_on?: number;
  cited_by_accounts_count?: number;
  cited_by_msm_count?: number;
  cited_by_feeds_count?: number;
  cited_by_fbwalls_count?: number;
  cited_by_policies_count?: number;
  cited_by_wikipedia_count?: number;
  cited_by_patents_count?: number;
  cited_by_peer_review_sites_count?: number;
  cited_by_rdts_count?: number;
  readers_count?: number;
  [key: string]: unknown;
}

export interface AltmetricPosts {
  [sourceType: string]: Array<Record<string, unknown>> | undefined;
}

export type AltmetricResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "not_found" }
  | { kind: "forbidden"; message?: string }
  | { kind: "missing_key" }
  | { kind: "error"; status?: number; message: string };

export const DEFAULT_INCLUDE_SOURCES = "news,blogs,policy,wikipedia,reddit,peer_reviews,patent";

export class AltmetricClient {
  /** Raw response of the most recent request (for fixture capture). */
  lastRaw: HttpResult | null = null;
  /** Set once a fetch attempt is refused for tier reasons; caller stops calling fetch. */
  fetchForbidden = false;

  constructor(
    private readonly opts: {
      key?: string;
      base?: string;
      http: HttpClient;
      includeSources?: string;
    }
  ) {}

  private url(path: string): string {
    const base = (this.opts.base ?? "https://api.altmetric.com").replace(/\/$/, "");
    return `${base}${path}`;
  }

  private async getJson(url: string): Promise<AltmetricResult<Record<string, unknown>>> {
    if (!this.opts.key) return { kind: "missing_key" };
    let res: HttpResult;
    try {
      res = await this.opts.http.get(url, { accept: "application/json" });
    } catch (err) {
      return { kind: "error", message: err instanceof Error ? err.message : String(err) };
    }
    this.lastRaw = res;
    if (res.status === 404) return { kind: "not_found" };
    if (res.status === 403) {
      if (url.includes("/fetch/")) this.fetchForbidden = true;
      return { kind: "forbidden", message: res.text.slice(0, 200) };
    }
    if (res.status === 429) return { kind: "error", status: 429, message: "rate limited (check X-HourlyRateLimit headers)" };
    if (!res.ok) return { kind: "error", status: res.status, message: `HTTP ${res.status}` };
    try {
      return { kind: "ok", data: parseJson<Record<string, unknown>>(res) };
    } catch (err) {
      return { kind: "error", status: res.status, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async counts(idType: AltmetricIdType, idValue: string): Promise<AltmetricResult<AltmetricCounts>> {
    const res = await this.getJson(this.url(`/v1/${idType}/${idValue}`) + `?key=${encodeURIComponent(this.opts.key ?? "")}`);
    return res.kind === "ok" ? { kind: "ok", data: res.data as AltmetricCounts } : res;
  }

  async posts(idType: AltmetricIdType, idValue: string): Promise<AltmetricResult<AltmetricPosts>> {
    const include = this.opts.includeSources ?? DEFAULT_INCLUDE_SOURCES;
    const url =
      this.url(`/v1/fetch/${idType}/${idValue}`) +
      `?key=${encodeURIComponent(this.opts.key ?? "")}&include_sources=${encodeURIComponent(include)}`;
    const res = await this.getJson(url);
    return res.kind === "ok" ? { kind: "ok", data: res.data as AltmetricPosts } : res;
  }
}
