/** Canonical state rows (JSONL in data/state/). */

export interface AuthorRow {
  author_id: number;
  author_key: string; // scopus_<id> | orcid_<id>
  display_name: string | null;
  orcid: string | null;
  scopus_author_id: string | null;
  fakultas: string | null;
  status_jabatan: string | null;
  manifest_no: number | null;
  source_row: number;
  created_at: string;
}

export interface WorkRow {
  work_id: number;
  title: string | null;
  journal: string | null;
  year: number | null;
  type: string | null;
  created_at: string;
  updated_at: string;
}

export interface IdentifierRow {
  work_id: number;
  scheme: string;
  value: string;
  source: string;
  confidence: number;
}

export interface ProviderRecordRow {
  record_id: number;
  work_id: number;
  provider: string;
  matched_id_type: string;
  matched_id_value: string;
  provider_record_id: string | null;
  title: string | null;
  journal: string | null;
  year: number | null;
  as_of: string | null;
  coverage_tier: "mention" | "count" | "none" | "error";
  http_status: number | null;
  fetched_at: string;
  raw_path: string | null;
}

export interface MentionRow {
  mention_id: number;
  provider: string;
  record_id: number;
  work_id: number;
  source_type: string;
  source_subtype: string | null;
  title: string | null;
  url: string | null;
  url_canonical: string | null;
  outlet: string | null;
  outlet_domain: string | null;
  snippet: string | null;
  posted_at: string | null;
  provider_mention_id: string;
  fetched_at: string;
}

export interface CountRow {
  count_id: number;
  record_id: number;
  work_id: number;
  provider: string;
  category: string;
  metric: string;
  source_name: string | null;
  source_uri: string | null;
  value: number;
  as_of: string | null;
  fetched_at: string;
}

export interface JobRow {
  work_id: number;
  provider: string;
  scope: string | null;
  status: "pending" | "done" | "no_data" | "error" | "skipped";
  attempts: number;
  last_error: string | null;
  next_retry_at: string | null;
  updated_at: string;
}

export interface WorkAuthorRow {
  work_id: number;
  author_id: number;
  author_key: string;
  position: number | null;
  source: string; // scopus | orcid
  created_at: string;
}

/** Per-author discovery marker (last-wins; used for resume/freshness). */
export interface DiscoveryRow {
  author_key: string;
  works_found: number;
  new_works: number;
  orcid_works: number;
  scopus_docs: number;
  no_identifier: number;
  updated_at: string;
}

/** Raw provider payload archived on disk (pointer row, not the payload itself). */
export interface RawArchiveRow {
  work_id: number;
  provider: string;
  path: string; // relative to data/raw/
  fetched_at: string;
}
