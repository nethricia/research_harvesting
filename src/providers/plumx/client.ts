import { HttpClient, parseJson, type HttpResult } from "../../http/client.js";

/**
 * PlumX internal JSON API (undocumented, behind the plu.mx artifact page).
 * Verified 2026-12:
 *   GET {base}/artifact/{idType}/{idValue}
 *   GET {base}/artifact/{idType}/{idValue}/metricsEvidence?size=1        (discovery)
 *   GET {base}/artifact/{idType}/{idValue}/metricsEvidence/{group}?offset&size
 *
 * Gotchas encoded here:
 *  - Errors are HTTP 200 with {"errorCode":"NOT_FOUND","isSuccess":false}.
 *  - `page_total` is the number of rows on the current page, NOT the page count.
 *  - `total` is the authoritative item count; paginate against it.
 */

export type PlumxIdType = "doi" | "pmid" | "elsevierId";

export interface PlumxEvidenceRow {
  id: string;
  create_date?: number;
  title?: { link?: string; label?: string };
  source?: { link?: string; label?: string };
  snippet?: string;
  ref_id?: { type?: string; value?: string; link?: string };
}

export interface PlumxCounts {
  [category: string]: { total?: number; name?: string } | undefined;
}

export interface PlumxArtifact {
  identifier?: Record<string, Array<{ link?: string; value?: string }>>;
  bibliographic_data?: {
    artifact_title?: string;
    publication_title?: string;
    issn?: string;
    volume?: string;
    publication_date?: string;
    issue?: string;
  };
  plum_print_counts?: PlumxCounts;
  sort_count?: Record<string, { count_types?: Array<{ name?: string; total?: number; sources?: Array<{ name?: string; total?: number; uri?: string }> }> }>;
  most_recent_metrics_evidence?: Record<string, unknown>;
  refresh_date?: string;
  artifact_type?: string;
  document_type?: string;
  id?: string;
  [key: string]: unknown;
}

export interface PlumxEvidenceGroup {
  metric_counts?: { name?: string; total?: number; sources?: Array<{ name?: string; total?: number; ref_id?: string }> };
  ref_id_total?: number;
  artifacts?: PlumxEvidenceRow[];
  page_size?: number;
  page_total?: number;
  offset?: number;
  total?: number;
}

export const PLUMX_GROUPS = [
  "news",
  "blog",
  "wikipedia",
  "policy_citation",
  "patents",
  "clinical_citation",
] as const;

export type PlumxResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "not_found"; body: unknown }
  | { kind: "error"; status?: number; message: string };

export interface PlumxWorkIds {
  doi?: string | null;
  pmid?: string | null;
  elsevierId?: string | null;
}

export class PlumxClient {
  /** Raw response of the most recent request (for fixture capture). */
  lastRaw: HttpResult | null = null;

  constructor(
    private readonly opts: { base: string; http: HttpClient }
  ) {}

  private url(...parts: string[]): string {
    return [this.opts.base.replace(/\/$/, ""), ...parts].join("/");
  }

  private async getJson(url: string): Promise<PlumxResult<Record<string, unknown>>> {
    let res: HttpResult;
    try {
      res = await this.opts.http.get(url, { accept: "application/json" });
    } catch (err) {
      return { kind: "error", message: err instanceof Error ? err.message : String(err) };
    }
    this.lastRaw = res;
    if (res.status === 404) return { kind: "not_found", body: res.text };
    let body: Record<string, unknown>;
    try {
      body = parseJson<Record<string, unknown>>(res);
    } catch (err) {
      return { kind: "error", status: res.status, message: err instanceof Error ? err.message : String(err) };
    }
    if (body.errorCode || body.isSuccess === false) {
      const code = String(body.errorCode ?? "UNKNOWN");
      if (code === "NOT_FOUND" || body.httpStatus === 404) {
        return { kind: "not_found", body };
      }
      const status = Number(body.httpStatus ?? res.status);
      return { kind: "error", status, message: code + ": " + String(body.message ?? "") };
    }
    return { kind: "ok", data: body };
  }

  /** Encode an identifier for use as a single path segment, preserving `/` and `:`. */
  static encodeIdPath(value: string): string {
    return value
      .split("/")
      .map((seg) => encodeURIComponent(seg).replace(/%2F/gi, "/"))
      .join("/")
      .replace(/\?/g, "%3F")
      .replace(/#/g, "%23");
  }

  async artifact(idType: PlumxIdType, idValue: string): Promise<PlumxResult<PlumxArtifact>> {
    const res = await this.getJson(this.url("artifact", PlumxClient.encodeIdPath(idType), PlumxClient.encodeIdPath(idValue)));
    return res.kind === "ok" ? { kind: "ok", data: res.data as PlumxArtifact } : res;
  }

  /** Discovery: one row per group, returns group -> { total, ... }. */
  async evidenceGroups(idType: PlumxIdType, idValue: string): Promise<PlumxResult<Record<string, PlumxEvidenceGroup>>> {
    const res = await this.getJson(
      this.url("artifact", PlumxClient.encodeIdPath(idType), PlumxClient.encodeIdPath(idValue), "metricsEvidence") + "?size=1"
    );
    return res.kind === "ok" ? { kind: "ok", data: res.data as Record<string, PlumxEvidenceGroup> } : res;
  }

  async evidencePage(
    idType: PlumxIdType,
    idValue: string,
    group: string,
    offset: number,
    size: number
  ): Promise<PlumxResult<Record<string, PlumxEvidenceGroup>>> {
    const res = await this.getJson(
      this.url("artifact", PlumxClient.encodeIdPath(idType), PlumxClient.encodeIdPath(idValue), "metricsEvidence", PlumxClient.encodeIdPath(group)) +
        `?offset=${offset}&size=${size}`
    );
    return res.kind === "ok" ? { kind: "ok", data: res.data as Record<string, PlumxEvidenceGroup> } : res;
  }

  /** Yield every evidence row in a group, paginating on `total`. */
  async *evidenceAll(idType: PlumxIdType, idValue: string, group: string, size = 200): AsyncGenerator<PlumxEvidenceRow> {
    let offset = 0;
    while (true) {
      const page = await this.evidencePage(idType, idValue, group, offset, size);
      if (page.kind !== "ok") return;
      const group_ = page.data[group];
      const rows = group_?.artifacts ?? [];
      for (const row of rows) yield row;
      const total = group_?.total ?? offset + rows.length;
      offset += rows.length;
      if (rows.length === 0 || offset >= total) return;
    }
  }

  /** Resolve a work to a PlumX artifact trying doi -> pmid -> elsevierId. */
  async resolveArtifact(work: PlumxWorkIds): Promise<
    | { kind: "ok"; idType: PlumxIdType; idValue: string; artifact: PlumxArtifact }
    | { kind: "not_found" }
    | { kind: "error"; message: string }
  > {
    const attempts: Array<[PlumxIdType, string | null | undefined]> = [
      ["doi", work.doi],
      ["pmid", work.pmid],
      ["elsevierId", work.elsevierId],
    ];
    let sawError: string | null = null;
    for (const [idType, idValue] of attempts) {
      if (!idValue) continue;
      const res = await this.artifact(idType, idValue);
      if (res.kind === "ok") return { kind: "ok", idType, idValue, artifact: res.data };
      if (res.kind === "error") sawError = `${idType}: ${res.message}`;
    }
    if (sawError) return { kind: "error", message: sawError };
    return { kind: "not_found" };
  }
}
