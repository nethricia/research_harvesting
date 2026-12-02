import { HttpClient, parseJson, type HttpResult } from "../../http/client.js";

/**
 * ORCID Public API v3 (no key needed; 25k reads/day per IP).
 *  Works: GET https://pub.orcid.org/v3.0/{orcid}/works
 */

const BASE = "https://pub.orcid.org/v3.0";

export interface OrcidExternalId {
  "external-id-type"?: string; // "doi", "pmid", ...
  "external-id-value"?: string;
  "external-id-url"?: { value?: string };
  "external-id-relationship"?: string;
}

export interface OrcidWorkSummary {
  "put-code"?: number;
  title?: { title?: { value?: string } };
  type?: string;
  "publication-date"?: { year?: { value?: string }; month?: { value?: string } };
  "journal-title"?: { value?: string };
  "external-ids"?: { "external-id"?: OrcidExternalId[] };
  url?: { value?: string };
}

export interface OrcidWorks {
  orcid: string;
  works: OrcidWorkSummary[];
}

export class OrcidClient {
  /** Raw response of the most recent request (for fixture capture). */
  lastRaw: HttpResult | null = null;

  constructor(private readonly http: HttpClient) {}

  async works(orcid: string): Promise<OrcidWorks> {
    const res = await this.http.get(`${BASE}/${encodeURIComponent(orcid)}/works`, {
      accept: "application/vnd.orcid+json",
    });
    this.lastRaw = res;
    if (res.status === 404) throw new Error(`ORCID record not found: ${orcid}`);
    if (!res.ok) throw new Error(`ORCID HTTP ${res.status}: ${res.text.slice(0, 200)}`);
    const body = parseJson<{ group?: Array<{ "work-summary"?: OrcidWorkSummary[] }> }>(res);
    const works: OrcidWorkSummary[] = [];
    for (const g of body.group ?? []) {
      for (const w of g["work-summary"] ?? []) works.push(w);
    }
    return { orcid, works };
  }
}

/** Extract DOIs from a work summary's external IDs. */
export function doisFromWork(work: OrcidWorkSummary): string[] {
  return (work["external-ids"]?.["external-id"] ?? [])
    .filter((id) => (id["external-id-type"] ?? "").toLowerCase() === "doi")
    .map((id) => id["external-id-value"] ?? "")
    .filter((v) => v !== "");
}

export function titleFromWork(work: OrcidWorkSummary): string | null {
  return work.title?.title?.value ?? null;
}

export function yearFromWork(work: OrcidWorkSummary): number | null {
  const y = work["publication-date"]?.year?.value;
  const n = y ? Number(y) : NaN;
  return Number.isFinite(n) ? n : null;
}
