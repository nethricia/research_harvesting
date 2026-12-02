# Build Spec — Multi-Source Altmetrics Harvester (v1)

Status: draft for implementation
Date: 2026-12-02
Target: Node.js CLI, no database, file-based state, CSV/XLSX outputs

---

## 1. Purpose & scope

Harvest research outputs for a list of authors (ORCID and/or Scopus Author ID) and
collect altmetric / attention data from three providers:

1. **PlumX** (priority) — artifact metadata, aggregate counts, and mention-level evidence
2. **Altmetric** (supplementary) — attention score, per-source counts, mention-level posts when the tier allows
3. **Dimensions** (supplementary) — publication metadata, Altmetric score, citations, RCR

Capture rule: **mention-level when available; aggregate count when not.** A work is never
dropped because a provider lacks mention-level data.

### Locked decisions

- No database. No SQLite/Postgres/DuckDB. Working state and outputs are files.
- Outputs: CSV (primary) and XLSX (convenience). ODS optional, not required.
- Author input: `Daftar_Guru_Besar_UNPAD (2).xlsx` (19 authors, ORCID + Scopus ID).
- Altmetric: request Full Access; `auto` falls back to Counts-only on 403.
- Dimensions: support both Analytics and CRIS endpoints (`auto`).
- Document types: `article` (incl. articles in press) by default; `article,review`/`all` later.
- All three providers are implemented behind feature flags.
- Single-process, single-writer execution. Concurrency inside the process is allowed;
  two harvest processes must not write the same `state/` directory.

### Non-goals (v1)

- Web UI, API server, multi-user access.
- Real-time monitoring; refresh is batch/scheduled.
- Scraping HTML pages — use the internal JSON endpoints.
- Cross-provider mention merging (rows stay separate; URLs are canonicalized for analysis).

---

## 2. Provider access status

| Provider | Access | Notes |
|---|---|---|
| PlumX | Elsevier permission requested; internal JSON API | No auth required on the endpoint; permission is contractual |
| Altmetric | Key requested (SRAD) | Try Full Access (`fetch`); if 403, fall back to Counts-only automatically |
| Dimensions | Digital Science key required (separate from Elsevier) | Support **both** Analytics API and CRIS API endpoints |
| Scopus | Elsevier key (+ insttoken if off-campus) | Identity/works discovery only |
| ORCID | Public API, no key | Rate-limited |

Every provider adapter reports a `coverage_tier`:
`mention` | `count` | `none` | `error`.

---

## 3. Architecture

```
Daftar_Guru_Besar_UNPAD (2).xlsx  (19 authors)
    │  manifest parser (alias map, validation)
    ▼
[identity]  ORCID works  +  Scopus author search + AU-ID documents
    │       → authors, identifiers, works
    ▼
[plumx]     artifact summary  → aggregates + bibliographic + as_of
    │       metricsEvidence/{group} → mentions (paginated)
    ▼
[altmetric] counts (always) + fetch (if tier allows) → score + mentions
    │
    ▼
[dimensions] DOI-batch DSL → metadata + altmetric id + RCR + times cited
    │
    ▼
[normalize] unified mention/count rows, canonical URLs, coverage
    │
    ▼
JSONL state  →  compaction  →  CSV + XLSX
```

Enrichment order is fixed: **PlumX → Altmetric → Dimensions**, because PlumX backfills
missing DOI/PMID and Dimensions can supply an `altmetric_id` when Altmetric lookup by DOI fails.

---

## 4. On-disk layout

```
project/
  "Daftar_Guru_Besar_UNPAD (2).xlsx"   # input manifest (19 authors)
  config.env                   # keys and limits (never committed)
  data/
    raw/                       # archived provider payloads
      orcid/<orcid>/<ts>.json
      scopus/<author_key>/<ts>.json
      plumx/<work_id>/<ts>.json
      altmetric/<work_id>/<ts>.json
      dimensions/<batch_id>.json
    state/                     # append-only working state
      meta.json                # counters, schema version, last run
      authors.jsonl
      identifiers.jsonl
      works.jsonl
      provider_records.jsonl
      mentions.jsonl
      counts.jsonl
      jobs.jsonl
      runs.jsonl
    cache/                     # optional short-lived HTTP cache (TTL)
  out/
    csv/
      authors.csv
      works.csv
      work_authors.csv
      mentions.csv
      mentions_by_author.csv
      counts.csv
      counts_by_author.csv
      provider_records.csv
      coverage.csv
      runs.csv
      manifest_report.csv
    xlsx/
      harvest.xlsx
  logs/
    harvest-YYYYMMDD.log
```

`data/raw/` may be disabled with `--no-raw`. Retention: keep latest + one prior snapshot
per work (`RAW_KEEP=2`).

---

## 5. Data model (in-memory + JSONL)

IDs are allocated by the harvester, not derived from provider values, so a work discovered
without a DOI can gain one later without re-keying.

```ts
type Author = {
  author_id: number;
  author_key: string;          // scopus_<id> (fallback orcid_<id>)
  display_name?: string;
  orcid?: string;
  scopus_author_id?: string;
  fakultas?: string;           // manifest: Fakultas
  status_jabatan?: string;     // manifest: Status Jabatan
  notes?: string;
  manifest_no?: number;        // column A "No." (1–19)
  source_row?: number;         // Excel row number (5–23, audit)
  created_at: string;          // ISO
};

type Work = {
  work_id: number;
  title?: string;
  journal?: string;
  year?: number;
  type?: string;
  created_at: string;
  updated_at: string;
};

type Identifier = {
  work_id: number;
  scheme: "doi" | "pmid" | "pmcid" | "scopus_eid" | "scopus_author_id"
        | "dimensions_id" | "altmetric_id" | "plumx_artifact_id";
  value: string;               // normalized (see §6)
  source: string;              // which provider supplied it
  confidence: number;          // 0..1
};

type ProviderRecord = {
  record_id: number;
  work_id: number;
  provider: "plumx" | "altmetric" | "dimensions";
  matched_id_type: string;
  matched_id_value: string;
  provider_record_id?: string;
  title?: string;
  journal?: string;
  year?: number;
  as_of?: string;              // PlumX refresh_date / Altmetric published_on / fetch time
  coverage_tier: "mention" | "count" | "none" | "error";
  http_status?: number;
  fetched_at: string;
  raw_path?: string;           // pointer into data/raw
};

type Mention = {
  mention_id: number;
  provider: "plumx" | "altmetric";
  record_id: number;
  work_id: number;
  source_type: SourceType;
  source_subtype?: string;     // native group/metric name
  title?: string;
  url?: string;
  url_canonical?: string;
  outlet?: string;
  outlet_domain?: string;
  snippet?: string;
  posted_at?: string;
  provider_mention_id: string;
  fetched_at: string;
};

type Count = {
  count_id: number;
  record_id: number;
  work_id: number;
  provider: "plumx" | "altmetric" | "dimensions";
  category: CountCategory;
  metric: string;              // native metric name
  source_name?: string;
  source_uri?: string;
  value: number;
  fetched_at: string;
};

type Job = {
  work_id: number;
  provider: "plumx" | "altmetric" | "dimensions";
  scope?: string;              // e.g. plumx group or dimensions batch
  status: "pending" | "done" | "no_data" | "error" | "skipped";
  attempts: number;
  last_error?: string;
  next_retry_at?: string;
  updated_at: string;
};

type SourceType =
  | "news" | "blog" | "policy" | "patent" | "wikipedia"
  | "clinical_guideline" | "peer_review" | "reddit" | "social"
  | "video" | "podcast" | "qa" | "other";

type CountCategory =
  | "citation" | "mention" | "capture" | "social_media" | "usage" | "attention";
```

### JSONL conventions

- One JSON object per line, UTF-8, `\n`.
- Append-only. Updates are new lines with the same primary key; the last line wins.
- Startup replays each file into a `Map`, keyed by:
  - `authors`: `author_key`
  - `identifiers`: `${scheme}:${value}`
  - `works`: `work_id`
  - `provider_records`: `${work_id}:${provider}` (latest snapshot per provider)
  - `mentions`: `${provider}:${provider_mention_id}`
  - `counts`: `${record_id}:${category}:${metric}:${source_name ?? ""}`
  - `jobs`: `${work_id}:${provider}:${scope ?? ""}`
- `meta.json` holds `{ schema_version, next_author_id, next_work_id, next_record_id, next_mention_id, next_count_id }`.
- Writes go through a single writer that buffers and flushes; `fsync` at run end.

### Why no database — and the limits

Loading JSONL into memory is simple, inspectable, portable, and needs no service.
Trade-offs to accept:

- No transactions. Use write-to-temp + atomic rename for compaction; never edit in place.
- Startup cost grows with file size. At ~2k works / ~50k mentions this is milliseconds.
- Practical ceiling: **~200k works / ~2M mention-and-count rows** on a 4 GB heap.
  Beyond that, shard by author cohort (`--shard-by-author`) or revisit the decision.
- Single writer only. A lock file (`data/state/.lock`) prevents concurrent runs.

---

## 6. Identity & matching rules

### Manifest (confirmed input)

File: `Daftar_Guru_Besar_UNPAD (2).xlsx`
Sheet: **`Top 2% Scientists 2026`** (sheet 1; sheets 2–3 are reference summaries, ignore)
Header row: **4** · Data rows: **5–23** · Records: **19**

Confirmed column mapping:

| Col | Header (Indonesian) | Canonical | Example |
|---|---|---|---|
| A | `No.` | `manifest_no` | `1` |
| B | `Nama Peneliti / Dosen` | `display_name` | `Prof. Nasrul Wathoni, S.Si., Apt., M.Si., PhD.` |
| C | `Fakultas` | `fakultas` | `Fakultas Farmasi` |
| D | `Status Jabatan` | `status_jabatan` | `Guru Besar Aktif` / `Dosen / Peneliti` |
| E | `Scopus ID` | `scopus_author_id` | `55520893400` |
| F | `Link Profil Scopus` | *(ignored, derivable)* | `Profil Scopus (55520893400)` |
| G | `ORCID ID` | `orcid` | `0000-0002-5985-6909` |

Header detection: scan the first 10 rows for a row containing `Scopus` and (`ORCID` or `Nama`).
Override with `--header-row N`. Sheet override with `--sheet NAME`.
Rows 1–3 are title/source metadata and must be skipped.
`manifest_no` comes from column A (1–19); `source_row` stores the Excel row (5–23) for audit.

Canonical columns and aliases:

| Canonical | Aliases (case/space/underscore-insensitive) |
|---|---|
| `author_key` | `key`, `id`, `author` *(absent in this file — generated)* |
| `display_name` | `nama peneliti / dosen`, `nama`, `name`, `author name` |
| `fakultas` | `fakultas`, `faculty` |
| `status_jabatan` | `status jabatan`, `status`, `position` |
| `orcid` | `orcid id`, `orcid_id`, `orcid-id`, `orcid` |
| `scopus_author_id` | `scopus id`, `scopus_id`, `author id`, `scopus author id` |
| `notes` | `note`, `remarks` |

Rules:
- At least one of `orcid` / `scopus_author_id` must be non-empty.
- `author_key` = `scopus_<id>` when a Scopus ID exists, else `orcid_<id>`.
- ORCID: trim, strip `https://orcid.org/`/`orcid.org/`, uppercase the final check character.
  Accept `X` (e.g. `0000-0001-5894-116X`). Validate ISO 7064 mod 11-2; invalid → `status=invalid`.
- Scopus ID: digits only; strip a leading `AUTHOR_ID:`; length 9–11.
- Duplicates (same ORCID or Scopus ID) merge; conflicting names/faculty →
  `out/csv/manifest_report.csv` with `status=conflict`.
- Rows with neither ID → `status=skipped` and are excluded.
- Expected result for this file: **19 valid, 0 skipped, 0 invalid, 0 conflicts**
  (verified: all ORCIDs match `\d{4}-\d{4}-\d{4}-\d{3}[\dX]`, all Scopus IDs are digits,
  no duplicate ORCID or Scopus ID).

### Work discovery

For each author:
1. ORCID → `GET https://pub.orcid.org/v3.0/{orcid}/works`.
2. Scopus author search by ORCID → `author_id`.
3. Scopus documents → `AU-ID(n)` + `DOCUMENT_TYPES` filter, `view=STANDARD`, `count=200`,
   cursor pagination.

`DOCUMENT_TYPES` defaults to `article` (Scopus `DOCTYPE(ar) OR PUBSTAGE(aip)`). Set
`article,review` to include reviews, or `all` to lift the filter in a later iteration.
ORCID works are filtered client-side to `journal-article` (plus `review` when enabled).

Merge into works using this precedence:

| Priority | Scheme | Normalization |
|---|---|---|
| 1 | DOI | lowercase; strip `https://doi.org/`, `http://dx.doi.org/`, `doi:`; decode `%2F` |
| 2 | PMID | digits only |
| 3 | Scopus EID | `2-s2.0-` prefix preserved |
| 4 | title + year | **review only** — never auto-merge |

`identifiers.jsonl` is the index. On lookup, try every identifier the candidate carries; if
any matches an existing work, reuse that `work_id`. Otherwise allocate a new one.

Ambiguous title matches go to `out/csv/manifest_report.csv` with `status=needs_review`.

---

## 7. Provider contracts

### 7.1 PlumX (priority)

Base: `https://plu.mx/api/v1`

```
GET /artifact/{idType}/{idValue}
GET /artifact/{idType}/{idValue}/metricsEvidence?size=1
GET /artifact/{idType}/{idValue}/metricsEvidence/{group}?offset={n}&size={s}
```

- `idType`: try `doi` → `pmid` → `elsevierId` (value `2-s2.0-…`).
- Groups: `news`, `blog`, `wikipedia`, `policy_citation`, `patents`, `clinical_citation`.
- Discovery call (`?size=1`) returns group keys and `total`; skip groups with `total = 0`.
- Page with `size=200`; stop when `offset >= total` or fewer rows than `size` are returned.
- **`page_total` is the row count on the current page, not the page count.**
- Errors are HTTP 200 with `{"errorCode":"NOT_FOUND","isSuccess":false,"httpStatus":404}`.
  Parse the body; do not rely on status codes.
- `refresh_date` → `as_of`. `bibliographic_data` → title/journal/year backfill.
- `plum_print_counts` and `sort_count` → `counts`.
- No auth, no cookies. Headers: `Accept: application/json`, descriptive UA.
- Throttle: `PLUMX_DELAY_MS=1200` minimum between request starts + jitter; serial.
  Cache 7 days.

Mention ID: `artifacts[].id` (UUID). Fallback if absent:
`sha256("plumx|"+group+"|"+(title.link||"")+"|"+(source.label||"")+"|"+create_date)`.

### 7.2 Altmetric (supplementary)

```
GET https://api.altmetric.com/v1/{doi|pmid}/{value}?key=…
GET https://api.altmetric.com/v1/fetch/{doi|pmid}/{value}?key=…
```

- `ALTMETRIC_TIER=auto` (default): attempt `fetch`; on 403 fall back to counts for the whole
  run, log once, and continue without per-work retries.
- `ALTMETRIC_TIER=full`: require `fetch`; abort the provider on 403.
- `ALTMETRIC_TIER=counts`: never call `fetch`.
- Counts endpoint always attempted when the tier is `auto` or `counts`.
- `include_sources=news,blogs,policy,wikipedia,reddit,peer_reviews,patent` to trim payload.
- The fetch response nests the source map under a top-level `posts` key
  (`{ ..., posts: { news: [...], blogs: [...] } }`); the parser accepts both that shape
  and a bare source map, and skips non-array values (`counts`, scalars).
- `posts.{type}[]` → mentions; `author.name` → outlet; `url`/`page_url` → link.
- Twitter posts are content-stripped by Altmetric (id/date/sentiment only).
- Mention ID: `sha256("altmetric|"+type+"|"+(url||"")+"|"+(posted_on||"")+"|"+(title||""))`.
- Throttle: `ALTMETRIC_DELAY_MS=1500` minimum between request starts + jitter; serial.

### 7.3 Dimensions (supplementary)

```
# Analytics API (preferred)
POST https://app.dimensions.ai/api/auth      {"key":"…"}  → {"token":"…"}
POST https://app.dimensions.ai/api/dsl/v2    Authorization: Bearer <token>

# CRIS API (alternative; same paths, dedicated host)
POST https://cris-api.dimensions.ai/api/auth
POST https://cris-api.dimensions.ai/api/dsl/v2
```

```
search publications
  where doi in ["10.…", "10.…"]
  return publications[id + doi + title + year + type + altmetric + altmetric_id
                      + times_cited + relative_citation_ratio + open_access + researchers]
```

- `DIMENSIONS_API=auto|analytics|cris` (default `auto`): use Analytics; on 401/403 retry
  once against CRIS (a 404 for a DOI means no record, not a fallback trigger). Both use the
  same DSL grammar and two-step auth; if `/api/dsl/v2` 404s on CRIS, retry `/api/dsl`.
- Same API key works for whichever product the institution is entitled to. CRIS is
  versioned more slowly and omits faceting/expert identification — we use neither.
- Batch 50 (`DIMENSIONS_BATCH_SIZE`) DOIs per query. Token valid ~2 h; re-auth once on 401.
- Throttle: `DIMENSIONS_DELAY_MS=2500` between request starts (≈24 req/min < 30 limit).
- No mention-level data. `coverage_tier = count`.
- `altmetric_id` is written to `identifiers` when Altmetric has no DOI match.

### 7.4 Scopus & ORCID (identity only)

```
GET https://api.elsevier.com/content/search/author?query=ORCID(…)
GET https://api.elsevier.com/content/search/scopus?query=AU-ID(n) AND (DOCTYPE(ar) OR PUBSTAGE(aip))&view=STANDARD&count=200&cursor=*
GET https://pub.orcid.org/v3.0/{orcid}/works
```

Document types (`DOCUMENT_TYPES`, default `article`):

| Value | Scopus filter |
|---|---|
| `article` (default) | `DOCTYPE(ar) OR PUBSTAGE(aip)` — articles + articles in press |
| `article,review` | `(DOCTYPE(ar) OR DOCTYPE(re) OR PUBSTAGE(aip))` |
| `all` | no DOCTYPE filter |

Other codes available for future use: `cp` conference paper, `ch` book chapter, `sh` short
survey, `le` letter, `ed` editorial, `er` erratum, `no` note, `pr` press release, `ab`
abstract report, `bk` book, `bz` business article, `cr` conference review.
ORCID works are filtered client-side by `type` (`journal-article`, `review`, …) because
ORCID exposes no Scopus doctype.

- Follow `search-results.cursor.@next` until absent/`*`.
- Scopus quotas: author search 5k/week, document search 20k/week.
- ORCID: 12 req/s, 25k reads/day.

---

## 8. Normalization

### Source type mapping

| PlumX group | Altmetric source | `source_type` |
|---|---|---|
| `news` | `news` | `news` |
| `blog` | `blogs` | `blog` |
| `wikipedia` | `wikipedia` | `wikipedia` |
| `policy_citation` | `policy` | `policy` |
| `patents` | `patent` | `patent` |
| `clinical_citation` | `guideline` | `clinical_guideline` |
| — | `peer_reviews`, `f1000` | `peer_review` |
| — | `reddit` | `reddit` |
| — | `twitter`, `facebook`, `linkedin`, `bluesky`, `weibo`, `pinterest`, `googleplus` | `social` |
| — | `video` | `video` |
| — | `podcasts` | `podcast` |
| — | `q&a` | `qa` |
| — | `misc`, `book_reviews`, `syllabi`, `seminars` | `other` |

### Count category mapping

| Native metric | `category` |
|---|---|
| `NEWS_COUNT`, `REFERENCE_COUNT`, `ALL_BLOG_COUNT` | `mention` |
| `CITED_BY_COUNT`, `POLICY_CITED_BY_COUNT`, `PATENT_FAMILY_COUNT`, `CLINICAL_CITED_BY_COUNT` | `citation` |
| `READER_COUNT` | `capture` |
| `FACEBOOK_COUNT` | `social_media` |
| Altmetric `score` | `attention` |
| Altmetric `cited_by_*` | `mention` (news/blog/policy/wikipedia) or `social` (twitter/facebook) |
| Dimensions `times_cited`, `relative_citation_ratio` | `citation` |

Store the native metric name verbatim in `metric`; never discard it.

### URL canonicalization

`url_canonical` = lowercase scheme/host, strip `www.`, drop `utm_*`, `fbclid`, `gclid`,
`ref`, trailing slash; keep path and meaningful query. Used only for analysis and
cross-provider matching — rows stay separate.

### Mentions without URLs

PlumX `news` records often have `title.link = ""`. Keep the row with
`url = null`, `outlet`, `title`, `posted_at`, `snippet`. Optionally enrich later
(GDELT title search) with `url_source` and `match_confidence` columns; enrichment is v2.

---

## 9. Jobs, resume, retry

- A job exists per `(work_id, provider[, scope])`. PlumX scope = group key.
- Before a request, check `jobs` and `provider_records` freshness:
  - `done` + `fetched_at` within `REFRESH_DAYS` (default 7) → skip.
  - `no_data` within `REFRESH_DAYS` → skip.
  - `error` with `next_retry_at > now` → skip.
- `--resume` replays `jobs.jsonl` and continues.
- Retry: 3 attempts, exponential backoff `1s, 4s, 15s` + jitter; 429 honors
  `Retry-After`/`X-RateLimit-Reset`; 5xx is retryable; 4xx is not (except 429).
- Provider-level abort: 401/403 from PlumX or Altmetric fetch stops that provider for the
  run and marks remaining jobs `skipped` with a reason.
- Graceful shutdown on SIGINT: finish the in-flight request, flush, write `runs.jsonl`.

---

## 10. Dedupe & compaction

### During a run

- Load all JSONL into `Map`s at startup.
- `mentions`: key `${provider}:${provider_mention_id}` — first write wins, but a later
  snapshot with a newer `fetched_at` replaces it in memory.
- `counts`: key `${record_id}:${category}:${metric}:${source_name}`.
- Append only when the key is new or the value changed.

### Compaction

`harvest compact`:
1. Replay all JSONL.
2. Write deduped, sorted rows to `data/state/compact/`.
3. Validate line counts and JSON parse.
4. Atomic rename over `data/state/`.
5. Archive the previous state to `data/state/archive/<timestamp>/` (keep 2).

Run automatically after a full harvest (`--compact`) or weekly via cron.

---

## 11. Export

### CSV (primary)

- One file per table in `out/csv/`.
- UTF-8, comma-separated, `\n` line endings, ISO 8601 timestamps.
- **UTF-8 BOM by default** so Excel opens accented text correctly; `--no-bom` disables.
- Quote fields containing commas/quotes/newlines. Null → empty string.
- Column order is fixed and documented in `out/csv/README.txt`.

### XLSX (convenience)

- One workbook `out/xlsx/harvest.xlsx` via a streaming writer (`exceljs`).
- Sheets: `README`, `Coverage`, `Works`, `Authors`, `Mentions`, `MentionsByAuthor`,
  `Counts`, `CountsByAuthor`, `ProviderRecords`, `Runs`.
- Freeze the header row, add autofilter, bold header, sensible widths.
- Excel limits to handle:
  - 1,048,576 rows per sheet → split into `Mentions_1`, `Mentions_2`, … with a note in `README`.
  - 32,767 characters per cell → truncate `snippet` at 32,000 and append `…`; full text stays in JSONL/raw.
  - Sheet names ≤ 31 chars.
- Dates as ISO strings (not Excel date cells) to avoid timezone drift.
- Numbers as numbers so sorting/filtering works.

### Table schemas

`works.csv`
`work_id, doi, pmid, scopus_eid, title, journal, year, type, plumx_artifact_id, altmetric_id, dimensions_id, author_keys, updated_at`

`authors.csv`
`author_id, author_key, display_name, orcid, scopus_author_id, fakultas, status_jabatan, manifest_no, source_row, notes`

`work_authors.csv`
`work_id, author_id, author_key, position`

`mentions.csv` (work grain)
`mention_id, provider, work_id, doi, work_title, author_keys, source_type, source_subtype, outlet, outlet_domain, title, url, url_canonical, posted_at, snippet, fetched_at`

`mentions_by_author.csv` (fan-out, one row per mention × manifest author)
`mention_id, provider, author_key, author_name, fakultas, orcid, work_id, doi, work_title, source_type, source_subtype, outlet, outlet_domain, title, url, posted_at`

`counts.csv` (work grain)
`count_id, provider, work_id, doi, author_keys, category, metric, source_name, source_uri, value, as_of, fetched_at`

`counts_by_author.csv` (fan-out)
`count_id, provider, author_key, fakultas, work_id, doi, category, metric, value, as_of`

`provider_records.csv`
`record_id, provider, work_id, doi, matched_id_type, matched_id_value, provider_record_id, coverage_tier, as_of, http_status, fetched_at`

`coverage.csv`
`work_id, doi, title, author_keys, has_doi, has_pmid, plumx_tier, plumx_groups, plumx_mentions, altmetric_tier, altmetric_mentions, dimensions_tier, total_mentions, last_fetched`

`runs.csv`
`run_id, provider, author_key, started_at, finished_at, status, requests, errors, notes`

`manifest_report.csv`
`row_number, author_key, orcid, scopus_author_id, status, message`

### Denormalization & author fan-out

A work can carry more than one manifest author (common within one faculty). Therefore:

- Work-grain files (`works`, `mentions`, `counts`, `coverage`) carry `author_keys`
  as a semicolon-separated list.
- `mentions_by_author.csv` and `counts_by_author.csv` fan out one row per author, so
  per-author analysis needs no joins. With 19 authors the inflation is negligible.
- `mentions`/`counts` also carry `doi` and `work_title` to avoid joins. Duplication is intentional.

---

## 12. CLI & configuration

```
# defaults match the confirmed UNPAD workbook
harvest init      --manifest "Daftar_Guru_Besar_UNPAD (2).xlsx" \
                  --sheet "Top 2% Scientists 2026" --header-row 4
harvest verify    [--doi 10.1038/nature14539]
harvest manifest  --file "Daftar_Guru_Besar_UNPAD (2).xlsx" [--sheet …] [--header-row …]
harvest works     --author <key> | --all [--document-types article|article,review|all]
harvest enrich    --provider plumx|altmetric|dimensions --all [--resume]
harvest export    --format csv,xlsx --out ./out
harvest coverage
harvest compact
harvest status
```

Environment (`config.env`):

```
ELS_API_KEY=
ELS_INST_TOKEN=
ALTMETRIC_KEY=
ALTMETRIC_TIER=auto            # auto | full | counts
DIMENSIONS_KEY=
DIMENSIONS_API=auto            # auto | analytics | cris
DIMENSIONS_BASE_ANALYTICS=https://app.dimensions.ai
DIMENSIONS_BASE_CRIS=https://cris-api.dimensions.ai
DOCUMENT_TYPES=article         # article | article,review | all

# ---- Politeness ---------------------------------------------------------
# Minimum delay between the START of two consecutive requests, per provider.
# All requests are strictly serial; jitter is added on top; a longer rest
# happens every HTTP_REST_EVERY requests; any 429/5xx slows the client down
# adaptively (x1.5, cap x8); Retry-After is always honoured.
PLUMX_BASE=https://plu.mx/api/v1
PLUMX_DELAY_MS=1200
ALTMETRIC_DELAY_MS=1500
DIMENSIONS_DELAY_MS=2500
SCOPUS_DELAY_MS=700
HTTP_JITTER_MS=800
HTTP_REST_EVERY=30
HTTP_REST_MS=8000
HTTP_REST_JITTER_MS=7000
DIMENSIONS_BATCH_SIZE=50

REFRESH_DAYS=7
RAW_KEEP=2
USER_AGENT=ResearchHarvester/1.0 (dissertation; you@university.edu)
```

Feature flags: `PLUMX_ENABLED`, `ALTMETRIC_ENABLED`, `DIMENSIONS_ENABLED` (default `true`
when the key/permission is present). A run with PlumX only must complete end-to-end.

---

## 13. Logging & observability

- `pino` JSON logs to `logs/harvest-YYYYMMDD.log` + human-readable console output.
- Every request logs: provider, work_id, endpoint, status, duration, attempt.
- `harvest status` prints: counts per provider/tier, pending jobs, errors, last run, quota headers seen.
- Run summary at the end: requests, successes, 404s, errors, mentions, counts, duration.

---

## 14. Acceptance criteria

### Phase 0 — access & fixtures
- `harvest verify` checks one known DOI per provider and prints status + `coverage_tier`.
- Fixtures saved for: PlumX artifact + all six evidence groups, Altmetric counts, Altmetric fetch (if allowed), Dimensions query.
- A `NOT_FOUND` PlumX response is distinguished from a transport error.

### Phase 1 — skeleton
- Project builds; `harvest --help` works; no network in tests.
- `meta.json` counters allocate unique IDs.
- Lock file prevents a second concurrent writer.

### Phase 2 — manifest & identity
- Reads `Daftar_Guru_Besar_UNPAD (2).xlsx`, sheet `Top 2% Scientists 2026`, header row 4.
- **19 valid records, 0 skipped, 0 invalid, 0 conflicts**; `manifest_report.csv` confirms.
- All 19 have both `scopus_author_id` and `orcid`; `fakultas` and `status_jabatan` populated.
- Default `DOCUMENT_TYPES=article` yields only articles and articles in press.
- ≥95% of discovered works carry a DOI or PMID.
- Duplicate author/work rows do not produce duplicate works.

### Phase 3 — PlumX artifact & counts
- `counts.csv` contains every category/count type/source from `sort_count`.
- `as_of` equals PlumX `refresh_date`; `plumx_artifact_id` persisted.
- DOI → PMID → elsevierId fallback verified on at least 3 works.

### Phase 4 — PlumX mentions
- Every group paginated to `total`; no duplicate `provider_mention_id`.
- News rows without a URL are retained.
- `mentions.csv` opens in Excel with correct accents and no cell overflow.

### Phase 5 — Altmetric
- `ALTMETRIC_TIER=auto`: counts captured, `fetch` attempted, 403 falls back to `count`
  exactly once and does not abort the run or retry per work.
- `full` aborts the provider on 403; `counts` never calls `fetch`.
- `coverage_tier` correctly records `count` vs `mention`.

### Phase 6 — Dimensions
- Analytics and CRIS endpoints both tested; `DIMENSIONS_API=auto` selects the entitled one.
- 100-DOI batch returns matching publications; token refresh works after expiry.
- `altmetric_id` backfill links at least one work that DOI lookup missed.

### Phase 7 — export & coverage
- All CSV files parse in pandas/R; XLSX opens without repair prompts.
- `coverage.csv` totals reconcile with `mentions.csv` + `counts.csv`.
- `mentions_by_author.csv` row count equals the sum of `mentions` fan-out across `work_authors`.
- `fakultas` is populated on every author row (19/19).
- Re-running `export` is deterministic (same row order, same content).

### Phase 8 — resilience & scale
- Kill the process mid-run; `--resume` completes with no duplicate mentions.
- Compact → export produces identical tables.
- A 100-author dry run completes within provider quotas.

---

## 15. Risks & mitigations

| Risk | Mitigation |
|---|---|
| PlumX internal API changes | Versioned parser, fixtures, schema-drift test, raw JSON archive |
| ToS challenge | Written permission on file, honest UA, 1.5 rps, local cache, publish aggregates not raw dumps |
| Altmetric Fetch denied | Tiered model; counts-only path already implemented |
| No Dimensions key | Feature flag; `coverage_tier=none`; SRAD can add it |
| News rows without URLs | Keep headline/outlet/date/snippet; v2 GDELT enrichment |
| No DB transactions | Atomic rename, append-only log, compaction validation, lock file |
| JSONL memory growth | Shard by author; documented ceiling ~200k works |
| Excel limits | Row splitting, cell truncation, ISO date strings |
| Author/DOI ambiguity | `manifest_report.csv` + review; never auto-merge on title |

---

## 16. Resolved & open items

Resolved:
1. Manifest — 19 authors, sheet `Top 2% Scientists 2026`, header row 4, Scopus ID + ORCID complete.
2. Altmetric — request Full Access; `ALTMETRIC_TIER=auto` falls back to Counts-only on 403.
3. Dimensions — support both Analytics and CRIS; `DIMENSIONS_API=auto` selects the entitled one.
4. Document types — `DOCUMENT_TYPES=article` by default (articles + articles in press);
   `article,review` or `all` available via flag/config for a later iteration.

Open:
5. `url_canonical` strip rules for Indonesian/regional outlets (e.g. `?utm_*`, `?ref=`).
6. Publication/licensing wording for the dissertation (aggregates vs raw mention dump).
