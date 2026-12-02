import type { HttpResult } from "../../http/client.js";
import { HttpClient, parseJson } from "../../http/client.js";

/**
 * Dimensions API (DSL v2). Two-step auth: key -> token (~2h), then Bearer token.
 * Two surfaces share the same paths; only the host differs:
 *   Analytics: https://app.dimensions.ai
 *   CRIS:      https://cris-api.dimensions.ai
 */

export interface DimensionsQueryResult {
  publications?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

export type DimensionsResult<T> =
  | { kind: "ok"; data: T; base: string }
  | { kind: "missing_key" }
  | { kind: "unauthorized"; base: string }
  | { kind: "error"; base?: string; message: string };

export interface DimensionsClientOptions {
  key?: string;
  mode: "auto" | "analytics" | "cris";
  baseAnalytics: string;
  baseCris: string;
  http: HttpClient;
}

export class DimensionsClient {
  /** Raw response of the most recent request (for fixture capture). */
  lastRaw: HttpResult | null = null;

  private token: { value: string; base: string; expiresAt: number } | null = null;

  constructor(private readonly opts: DimensionsClientOptions) {}

  private bases(): string[] {
    if (this.opts.mode === "analytics") return [this.opts.baseAnalytics];
    if (this.opts.mode === "cris") return [this.opts.baseCris];
    return [this.opts.baseAnalytics, this.opts.baseCris];
  }

  private async auth(base: string): Promise<{ ok: boolean; token?: string; status?: number }> {
    let res;
    try {
      res = await this.opts.http.post(
        `${base.replace(/\/$/, "")}/api/auth`,
        JSON.stringify({ key: this.opts.key ?? "" }),
        { "content-type": "application/json", accept: "application/json" }
      );
    } catch (err) {
      return { ok: false, status: undefined };
    }
    this.lastRaw = res;
    if (!res.ok) return { ok: false, status: res.status };
    try {
      const body = parseJson<{ token?: string }>(res);
      return body.token ? { ok: true, token: body.token } : { ok: false, status: res.status };
    } catch {
      return { ok: false, status: res.status };
    }
  }

  /** Get a cached token for a base, re-authenticating when near expiry (~2h). */
  private async tokenFor(base: string): Promise<string | null> {
    if (this.token && this.token.base === base && Date.now() < this.token.expiresAt) {
      return this.token.value;
    }
    const res = await this.auth(base);
    if (!res.ok || !res.token) return null;
    this.token = { value: res.token, base, expiresAt: Date.now() + 110 * 60 * 1000 };
    return res.token;
  }

  /** Execute a DSL query, falling back between surfaces per `mode`. */
  async query(dsl: string): Promise<DimensionsResult<DimensionsQueryResult>> {
    if (!this.opts.key) return { kind: "missing_key" };
    let lastAuth: string | null = null;
    for (const base of this.bases()) {
      const token = await this.tokenFor(base);
      if (!token) {
        lastAuth = base;
        continue; // no entitlement on this surface; try next
      }
      let res;
      try {
        res = await this.opts.http.post(`${base.replace(/\/$/, "")}/api/dsl/v2`, dsl, {
          authorization: `Bearer ${token}`,
          "content-type": "text/plain",
          accept: "application/json",
        });
      } catch (err) {
        return { kind: "error", base, message: err instanceof Error ? err.message : String(err) };
      }
      this.lastRaw = res;
      if (res.status === 401 || res.status === 403) {
        this.token = null; // force re-auth on next attempt
        lastAuth = base;
        continue;
      }
      if (!res.ok) {
        return { kind: "error", base, message: `HTTP ${res.status}: ${res.text.slice(0, 200)}` };
      }
      try {
        return { kind: "ok", base, data: parseJson<DimensionsQueryResult>(res) };
      } catch (err) {
        return { kind: "error", base, message: err instanceof Error ? err.message : String(err) };
      }
    }
    if (lastAuth) return { kind: "unauthorized", base: lastAuth };
    return { kind: "error", message: "no surfaces attempted" };
  }

  /** Batch DOI query used by the enrich pipeline. */
  async publicationsByDois(dois: string[]): Promise<DimensionsResult<DimensionsQueryResult>> {
    if (dois.length === 0) return { kind: "ok", base: "", data: { publications: [] } };
    const list = dois.map((d) => `"${d.replace(/"/g, '\\"')}"`).join(", ");
    const dsl =
      "search publications\n" +
      `  where doi in [${list}]\n` +
      "  return publications[id + doi + title + year + type + altmetric + altmetric_id" +
      " + times_cited + relative_citation_ratio + open_access + researchers]";
    return this.query(dsl);
  }
}
