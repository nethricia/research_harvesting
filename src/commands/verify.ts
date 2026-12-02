import fs from "node:fs";
import path from "node:path";
import type { Config } from "../config.js";
import { HttpClient, type HttpResult } from "../http/client.js";
import { AltmetricClient } from "../providers/altmetric/client.js";
import { DimensionsClient } from "../providers/dimensions/client.js";
import { OrcidClient } from "../providers/orcid/client.js";
import { PlumxClient, type PlumxEvidenceGroup, type PlumxResult } from "../providers/plumx/client.js";
import { ScopusClient } from "../providers/scopus/client.js";
import type { Paths } from "../fs/paths.js";
import { say } from "../util/log.js";

export interface VerifyOptions {
  providers?: string[];
  doi?: string;
  orcid?: string;
  saveFixtures: boolean;
}

export interface VerifyRow {
  provider: string;
  check: string;
  status: string;
  tier: string;
  http: number | null;
  notes: string;
}

const ALL_PROVIDERS = ["plumx", "altmetric", "dimensions", "scopus", "orcid"];

/** Phase 0 check: one known DOI per provider, fixtures captured. */
export async function runVerify(paths: Paths, cfg: Config, opts: VerifyOptions): Promise<VerifyRow[]> {
  const doi = opts.doi ?? cfg.VERIFY_DOI;
  const orcid = opts.orcid ?? cfg.VERIFY_ORCID;
  const wanted = opts.providers?.length ? opts.providers : ALL_PROVIDERS;
  const unknown = wanted.filter((p) => !ALL_PROVIDERS.includes(p));
  if (unknown.length > 0) throw new Error(`unknown provider(s): ${unknown.join(", ")} (expected ${ALL_PROVIDERS.join(", ")})`);

  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const fixtureDir = path.join(paths.fixtures, "verify", ts);
  fs.mkdirSync(fixtureDir, { recursive: true });

  const rows: VerifyRow[] = [];
  const save = (provider: string, name: string, url: string, res: HttpResult | null) => {
    if (!opts.saveFixtures || !res) return;
    const file = path.join(fixtureDir, provider, `${name}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let body: unknown;
    try {
      body = JSON.parse(res.text);
    } catch {
      body = res.text.slice(0, 2000);
    }
    fs.writeFileSync(
      file,
      JSON.stringify({ request: { provider, name, url, fetched_at: new Date().toISOString() }, status: res.status, body }, null, 2),
      "utf8"
    );
  };

  const http = new HttpClient({ userAgent: cfg.USER_AGENT, minDelayMs: 500, maxRetries: 1 });

  // --- PlumX (no key required) ---------------------------------------------
  if (wanted.includes("plumx")) {
    const client = new PlumxClient({ base: cfg.PLUMX_BASE, http });
    const art = await client.artifact("doi", doi);
    const groups = art.kind === "ok" ? await client.evidenceGroups("doi", doi) : null;
    const anyMentions =
      groups?.kind === "ok"
        ? Object.values(groups.data).some((g) => (g?.total ?? 0) > 0)
        : false;
    const page: PlumxResult<Record<string, PlumxEvidenceGroup>> | null =
      groups?.kind === "ok" && anyMentions ? await client.evidencePage("doi", doi, "news", 0, 5) : null;

    rows.push({
      provider: "plumx",
      check: `artifact/doi/${doi}`,
      status: art.kind === "ok" ? "ok" : art.kind === "not_found" ? "not_found" : "error",
      tier: art.kind === "ok" ? (anyMentions ? "mention" : "count") : "none",
      http: client.lastRaw?.status ?? null,
      notes: art.kind === "error" ? art.message : art.kind === "ok" ? `refresh_date=${art.data.refresh_date ?? "?"}` : "body-level NOT_FOUND",
    });
    save("plumx", "artifact", `${cfg.PLUMX_BASE}/artifact/doi/${doi}`, client.lastRaw);
    if (groups) {
      rows.push({
        provider: "plumx",
        check: "metricsEvidence?size=1",
        status: groups.kind === "ok" ? "ok" : groups.kind === "not_found" ? "not_found" : "error",
        tier: groups.kind === "ok" ? "mention" : "none",
        http: client.lastRaw?.status ?? null,
        notes:
          groups.kind === "ok"
            ? Object.entries(groups.data)
                .map(([k, v]) => `${k}=${v?.total ?? 0}`)
                .join(", ")
            : groups.kind === "error"
              ? groups.message
              : "not_found",
      });
      save("plumx", "metricsEvidence-groups", `${cfg.PLUMX_BASE}/artifact/doi/${doi}/metricsEvidence?size=1`, client.lastRaw);
    }
    if (page && page.kind === "ok") {
      const news = page.data["news"];
      rows.push({
        provider: "plumx",
        check: "metricsEvidence/news?offset=0&size=5",
        status: page.kind === "ok" ? "ok" : "error",
        tier: "mention",
        http: client.lastRaw?.status ?? null,
        notes: news ? `total=${news.total ?? "?"} rows=${news.artifacts?.length ?? 0}` : "",
      });
      save("plumx", "metricsEvidence-news-p0", `${cfg.PLUMX_BASE}/artifact/doi/${doi}/metricsEvidence/news?offset=0&size=5`, client.lastRaw);
    }
  }

  // --- Altmetric ------------------------------------------------------------
  if (wanted.includes("altmetric")) {
    const client = new AltmetricClient({ key: cfg.ALTMETRIC_KEY || undefined, http });
    const counts = await client.counts("doi", doi);
    rows.push({
      provider: "altmetric",
      check: `counts/doi/${doi}`,
      status: counts.kind,
      tier: counts.kind === "ok" ? "count" : "none",
      http: client.lastRaw?.status ?? null,
      notes: counts.kind === "ok" ? `score=${counts.data.score ?? "?"} id=${counts.data.altmetric_id ?? "?"}` : kindNote(counts.kind),
    });
    save("altmetric", "counts", `https://api.altmetric.com/v1/doi/${doi}`, client.lastRaw);

    if (cfg.ALTMETRIC_TIER !== "counts") {
      const posts = await client.posts("doi", doi);
      rows.push({
        provider: "altmetric",
        check: `fetch/doi/${doi}`,
        status: posts.kind,
        tier: posts.kind === "ok" ? "mention" : "none",
        http: client.lastRaw?.status ?? null,
        notes: posts.kind === "ok" ? `sources=${Object.keys(posts.data).filter((k) => Array.isArray(posts.data[k])).join(",")}` : kindNote(posts.kind),
      });
      save("altmetric", "fetch", `https://api.altmetric.com/v1/fetch/doi/${doi}`, client.lastRaw);
    } else {
      rows.push({ provider: "altmetric", check: "fetch/doi", status: "skipped", tier: "none", http: null, notes: "ALTMETRIC_TIER=counts" });
    }
  }

  // --- Dimensions ------------------------------------------------------------
  if (wanted.includes("dimensions")) {
    const client = new DimensionsClient({
      key: cfg.DIMENSIONS_KEY || undefined,
      mode: cfg.DIMENSIONS_API as "auto" | "analytics" | "cris",
      baseAnalytics: cfg.DIMENSIONS_BASE_ANALYTICS,
      baseCris: cfg.DIMENSIONS_BASE_CRIS,
      http,
    });
    const dsl =
      'search publications\n  where doi = "' + doi + '"\n' +
      "  return publications[id + doi + title + year + altmetric + altmetric_id + times_cited]";
    const res = await client.publicationsByDois([doi]);
    rows.push({
      provider: "dimensions",
      check: `dsl doi=${doi}`,
      status: res.kind,
      tier: res.kind === "ok" ? "count" : "none",
      http: client.lastRaw?.status ?? null,
      notes: res.kind === "ok" ? `publications=${res.data.publications?.length ?? 0} via=${res.base}` : kindNote(res.kind),
    });
    save("dimensions", "query", `${cfg.DIMENSIONS_BASE_ANALYTICS}/api/dsl/v2`, client.lastRaw);
  }

  // --- Scopus -----------------------------------------------------------------
  if (wanted.includes("scopus")) {
    const client = new ScopusClient({ apiKey: cfg.ELS_API_KEY || undefined, instToken: cfg.ELS_INST_TOKEN || undefined, http });
    if (!cfg.ELS_API_KEY) {
      rows.push({ provider: "scopus", check: "author/orcid", status: "missing_key", tier: "none", http: null, notes: "ELS_API_KEY not set" });
    } else {
      const res = await client.authorByOrcid(orcid);
      rows.push({
        provider: "scopus",
        check: `author/orcid/${orcid}`,
        status: res.entries.length > 0 ? "ok" : "not_found",
        tier: "none",
        http: client.lastRaw?.status ?? null,
        notes: `totalResults=${res.totalResults} entries=${res.entries.length}`,
      });
      save("scopus", "author-search", "https://api.elsevier.com/content/search/author", client.lastRaw);
    }
  }

  // --- ORCID -------------------------------------------------------------------
  if (wanted.includes("orcid")) {
    const client = new OrcidClient(http);
    try {
      const res = await client.works(orcid);
      rows.push({
        provider: "orcid",
        check: `works/${orcid}`,
        status: res.works.length > 0 ? "ok" : "not_found",
        tier: "none",
        http: client.lastRaw?.status ?? null,
        notes: `works=${res.works.length}`,
      });
      save("orcid", "works", `https://pub.orcid.org/v3.0/${orcid}/works`, client.lastRaw);
    } catch (err) {
      rows.push({
        provider: "orcid",
        check: `works/${orcid}`,
        status: "error",
        tier: "none",
        http: client.lastRaw?.status ?? null,
        notes: err instanceof Error ? err.message : String(err),
      });
    }
  }

  fs.writeFileSync(
    path.join(fixtureDir, "meta.json"),
    JSON.stringify({ doi, orcid, fixtures_saved: opts.saveFixtures, rows, generated_at: new Date().toISOString() }, null, 2),
    "utf8"
  );

  printTable(rows);
  say(`fixtures: ${fixtureDir}`);
  return rows;
}

function kindNote(kind: string): string {
  switch (kind) {
    case "missing_key":
      return "API key not configured";
    case "forbidden":
      return "403 — tier does not allow this endpoint";
    case "unauthorized":
      return "401/403 on all surfaces — check key/entitlement";
    case "not_found":
      return "no record for this identifier";
    default:
      return "";
  }
}

function printTable(rows: VerifyRow[]): void {
  const width = (rows: string[]) => Math.max(...rows.map((r) => r.length));
  const c1 = width(rows.map((r) => r.provider));
  const c2 = width(rows.map((r) => r.check));
  const c3 = width(rows.map((r) => r.status));
  const c4 = width(rows.map((r) => String(r.http ?? "-")));
  say("");
  for (const r of rows) {
    say(
      r.provider.padEnd(c1) + "  " +
        r.check.padEnd(c2) + "  " +
        r.status.padEnd(c3) + "  " +
        String(r.http ?? "-").padEnd(c4) + "  " +
        (r.tier !== "none" ? `[${r.tier}] ` : "") + r.notes
    );
  }
}
