# 05 — Data dictionary

Column-by-column reference. State files live in `data/state/*.jsonl` (one JSON object per
line); outputs in `out/csv/*.csv` and `out/xlsx/harvest.xlsx` (Phase 7).

Status: ✅ = written by implemented phases · 🔜 = written by Phase 7 export

## Common columns

| Column | Type | Meaning |
|---|---|---|
| `fetched_at` | ISO 8601 | when this row was harvested |
| `as_of` | ISO 8601 \| null | the provider's own metrics as-of date (PlumX `refresh_date`); `null` when the provider doesn't provide one |
| `source` | string | which provider supplied a value |
| `confidence` | 0–1 | identifier match confidence (1 = exact identifier match) |

## authors.jsonl → authors.csv ✅/🔜

| Column | Type | Meaning |
|---|---|---|
| `author_id` | int | harvester-allocated id |
| `author_key` | string | stable CLI key: `scopus_<id>` (fallback `orcid_<id>`) |
| `display_name` | string \| null | from the manifest |
| `orcid` | string \| null | normalised `0000-0000-0000-0000` (checksum-validated) |
| `scopus_author_id` | string \| null | digits only |
| `fakultas` | string \| null | faculty (manifest) |
| `status_jabatan` | string \| null | academic status (manifest) |
| `manifest_no` | int \| null | `No.` column |
| `source_row` | int | Excel row (audit) |
| `created_at` | ISO | first import |

## works.jsonl → works.csv ✅/🔜

| Column | Type | Meaning |
|---|---|---|
| `work_id` | int | harvester-allocated |
| `title` | string \| null | Scopus first, else ORCID/PlumX (backfill only) |
| `journal` | string \| null | `prism:publicationName` / ORCID journal / PlumX `publication_title` |
| `year` | int \| null | from cover date / publication date |
| `type` | string \| null | Scopus `subtypeDescription` normalised (article, review, …) |
| `issn` | string \| null | backfilled from PlumX when present |
| `created_at` / `updated_at` | ISO | merge timestamps |

## identifiers.jsonl ✅

| Column | Meaning |
|---|---|
| `work_id` | the canonical work |
| `scheme` | `doi` \| `pmid` \| `scopus_eid` \| `dimensions_id` \| `altmetric_id` |
| `value` | normalised value (DOI lowercase, PMID digits, EID `2-s2.0-…`) |
| `source` | `scopus` \| `orcid` \| `plumx` \| `altmetric` \| `dimensions` |
| `confidence` | 1 = identifier match; 0.9 = canonicalisation bridge |

## work_authors.jsonl → work_authors.csv ✅/🔜

| Column | Meaning |
|---|---|
| `work_id`, `author_id`, `author_key` | the link |
| `position` | author order in the Scopus byline when known |
| `source` | which discovery source created the link |

## provider_records.jsonl → provider_records.csv ✅/🔜

One **snapshot** per (work × provider) per run — analysis uses the latest.

| Column | Meaning |
|---|---|
| `record_id` | snapshot id |
| `provider` | `plumx` \| `altmetric` \| `dimensions` |
| `matched_id_type` / `matched_id_value` | the identifier that successfully resolved (or the best attempt for tier `none`) |
| `provider_record_id` | provider's own id (PlumX opaque id / Altmetric id / Dimensions `pub.*`) |
| `coverage_tier` | `mention` \| `count` \| `none` \| `error` |
| `as_of` | PlumX `refresh_date` (ISO) |
| `http_status` | last HTTP status (informational — PlumX errors are body-level) |
| `raw_path` | path under `data/raw/` for this snapshot's payload |

## mentions.jsonl → mentions.csv ✅/🔜 · mentions_by_author.csv 🔜

The core research table. Grain: **one row per mention** (never merged across providers).

| Column | Meaning |
|---|---|
| `mention_id` | harvester-allocated |
| `provider` | `plumx` \| `altmetric` |
| `record_id` | snapshot that produced it |
| `work_id` / `doi` / `work_title` | denormalised for analysis (no joins needed) |
| `author_keys` 🔜 | semicolon-separated manifest authors of the work |
| `source_type` | canonical: `news` `blog` `wikipedia` `policy` `patent` `clinical_guideline` `peer_review` `reddit` `social` `video` `podcast` `qa` `other` |
| `source_subtype` | native group/field name |
| `title` | mention headline |
| `url` | the mention's own link (often `null` for PlumX news) |
| `url_canonical` | normalised link for cross-provider comparison |
| `outlet` / `outlet_domain` | e.g. `Chemicals & Chemistry Daily` / `pubmed.ncbi.nlm.nih.gov` |
| `snippet` | excerpt (truncated to 32,000 chars in XLSX) |
| `posted_at` | ISO 8601 |
| `provider_mention_id` | PlumX UUID or SHA-256 — **stable across runs, the dedupe key** |

## counts.jsonl → counts.csv ✅/🔜 · counts_by_author.csv 🔜

Long format — one row per (work × provider × category × metric × source).

| Column | Meaning |
|---|---|
| `category` | `citation` \| `mention` \| `capture` \| `social_media` \| `usage` \| `attention` |
| `metric` | native name, verbatim: `NEWS_COUNT`, `READER_COUNT`, `CITED_BY_COUNT`, `ATTENTION_SCORE`, `cited_by_msm_count`, `RELATIVE_CITATION_RATIO`, … |
| `source_name` / `source_uri` | breakdown source when provided (e.g. Mendeley catalogue, `NEWS`) |
| `value` | the number |
| `as_of` | PlumX `refresh_date` (ISO) |

Note: PlumX `PLUM_PRINT_*` rows are category totals; `sort_count` rows are the full
breakdown — both are stored so nothing is lost.

## jobs.jsonl / discovery.jsonl / runs.jsonl / meta.json ✅

- **jobs**: `(work_id, provider, scope, status, attempts, last_error, next_retry_at, updated_at)`
  — the checkpoint ledger that makes every run resumable.
- **discovery**: per-author marker `(works_found, new_works, orcid_works, scopus_docs, no_identifier, updated_at)`.
- **runs**: one row per command run `(run_id, provider, author_key, started_at, finished_at, status, requests, errors, notes)`.
- **meta.json**: `schema_version`, per-kind ID counters, timestamps.

## manifest_report.csv ✅

| Column | Meaning |
|---|---|
| `row_number` | Excel row |
| `author_key`, `orcid`, `scopus_author_id` | parsed values |
| `status` | `valid` \| `skipped` \| `invalid` \| `conflict` |
| `message` | why (checksum, duplicate of row N, …) |

## coverage.csv 🔜 (Phase 7)

Per work: `has_doi`, `has_pmid`, per-provider tier, per-provider mention/group counts,
`total_mentions`, `last_fetched` — the first table to open when checking harvest quality.

---

Next: [06-usage.md](06-usage.md)
