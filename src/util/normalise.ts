/**
 * Normalisation helpers for identifiers and URLs.
 */

/** Normalize a DOI to a bare lowercase form, or null when not derivable. */
export function normaliseDoi(input: string | null | undefined): string | null {
  if (!input) return null;
  let s = String(input).trim();
  if (s === "") return null;
  s = s.replace(/^doi:\s*/i, "");
  s = s.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
  s = s.replace(/^info:doi\//i, "");
  try {
    if (/%/.test(s)) s = decodeURIComponent(s);
  } catch {
    /* leave as-is when malformed */
  }
  s = s.replace(/\s+/g, "").replace(/\.+$/, "").toLowerCase();
  return s === "" ? null : s;
}

export interface OrcidParse {
  ok: boolean;
  value: string | null;
  error?: string;
}

const ORCID_RE = /^(\d{4})-(\d{4})-(\d{4})-(\d{3}[\dX])$/;

/** ISO 7064 MOD 11-2 check digit validation for an ORCID iD (dashed form). */
export function orcidChecksumValid(orcid: string): boolean {
  const bare = orcid.replace(/-/g, "");
  if (!/^\d{15}[\dX]$/.test(bare)) return false;
  let total = 0;
  for (let i = 0; i < 15; i++) {
    total = (total + Number(bare[i])) * 2;
  }
  const result = (12 - (total % 11)) % 11;
  const check = result === 10 ? "X" : String(result);
  return check === bare[15];
}

/** Normalize an ORCID iD; accepts bare, dashed, or URL forms. */
export function parseOrcid(input: string | null | undefined): OrcidParse {
  if (!input) return { ok: false, value: null, error: "empty" };
  let s = String(input).trim();
  s = s.replace(/^https?:\/\/(pub\.)?(sandbox\.)?orcid\.org\//i, "");
  s = s.replace(/^orcid\.org\//i, "");
  s = s.replace(/[\s-]/g, "");
  if (s === "") return { ok: false, value: null, error: "empty" };
  if (!/^\d{15}[\dX]$/.test(s)) {
    return { ok: false, value: null, error: "format" };
  }
  const dashed = `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}-${s.slice(12)}`;
  if (!orcidChecksumValid(dashed)) {
    return { ok: false, value: dashed, error: "checksum" };
  }
  return { ok: true, value: dashed };
}

/** Normalize a Scopus author ID: digits only, optional AUTHOR_ID: prefix. */
export function parseScopusAuthorId(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = String(input).trim().replace(/^AUTHOR_ID:/i, "").replace(/\D/g, "");
  if (s.length < 9 || s.length > 11) return null;
  return s;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

const STRIP_PARAMS = [
  /^utm_/i,
  /^fbclid$/i,
  /^gclid$/i,
  /^mkt_tok$/i,
  /^mc_cid$/i,
  /^mc_eid$/i,
  /^ref$/i,
  /^_ga$/i,
];

/**
 * Canonical URL for analysis/cross-provider matching: lowercase host, no www,
 * tracking params and fragment removed, trailing slash trimmed (root excepted).
 */
export function canonicalUrl(input: string | null | undefined): string | null {
  if (!input) return null;
  let url: URL;
  try {
    url = new URL(String(input).trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.hostname = url.hostname.replace(/^www\./i, "").toLowerCase();
  url.hash = "";
  const keep = new URLSearchParams();
  for (const [key, value] of url.searchParams.entries()) {
    if (!STRIP_PARAMS.some((re) => re.test(key))) keep.append(key, value);
  }
  url.search = keep.toString();
  let out = url.toString();
  if (out.endsWith("/") && url.pathname !== "/") out = out.slice(0, -1);
  return out;
}

export { hostOf };
