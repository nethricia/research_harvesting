# 06 — Usage

## Requirements

- Node.js ≥ 20 (developed on 24)
- npm
- Keys (all optional; the tool degrades gracefully):
  - `ELS_API_KEY` (+ `ELS_INST_TOKEN` off-campus) — Scopus discovery
  - `ALTMETRIC_KEY` — Altmetric
  - `DIMENSIONS_KEY` — Dimensions
- PlumX needs **no key**.

## Setup

```bash
npm install
cp config.env.example config.env   # then edit: keys, USER_AGENT (put your real email)
npm test                           # 70 tests, no network
npm run typecheck
```

## CLI reference

All commands run from the project root; `npm run harvest -- <command> [options]`.

### `init` — create project structure

```bash
npm run harvest -- init --manifest "Daftar_Guru_Besar_UNPAD (2).xlsx"
# options: --sheet <name>  --header-row <n>   (defaults: "Top 2% Scientists 2026", 4)
```

Creates `data/`, `out/`, `logs/`, `meta.json`; with `--manifest` it also imports authors.

### `verify` — Phase 0 access check

```bash
npm run harvest -- verify                     # all providers, fixture capture on
npm run harvest -- verify --provider plumx    # one provider
npm run harvest -- verify --no-save-fixtures
```

Checks one known DOI per provider and prints status + coverage tier; saves raw fixtures
under `fixtures/verify/<timestamp>/`.

### `manifest` — (re)import the author workbook

```bash
npm run harvest -- manifest [--file x] [--sheet s] [--header-row n]
```

Writes `data/state/authors.jsonl` + `out/csv/manifest_report.csv`. Idempotent: existing
`author_id`s are preserved.

### `works` — discover each author's publications

```bash
npm run harvest -- works                       # all authors
npm run harvest -- works --author scopus_57214272235
npm run harvest -- works --document-types article,review
```

Merges ORCID works + Scopus documents (DOI → PMID → EID), writes `works.jsonl`,
`identifiers.jsonl`, `work_authors.jsonl`, `discovery.jsonl`, `runs.jsonl`.

### `enrich` — harvest provider data for works

```bash
npm run harvest -- enrich --provider plumx                # all works, resume on
npm run harvest -- enrich --provider plumx --limit 5      # small batch (testing)
npm run harvest -- enrich --provider plumx --author scopus_57214272235
npm run harvest -- enrich --provider plumx --force        # refetch despite freshness
npm run harvest -- enrich --provider altmetric            # needs ALTMETRIC_KEY
npm run harvest -- enrich --provider dimensions           # needs DIMENSIONS_KEY
```

Writes `provider_records.jsonl`, `counts.jsonl`, `mentions.jsonl`, `jobs.jsonl`; archives
raw payloads under `data/raw/`.

### `status` — state summary

```bash
npm run harvest -- status
```

Counters, per-file line counts, credential presence, last run.

### `export` — CSV/XLSX tables from state

```bash
npm run harvest -- export                       # CSV → out/csv/
npm run harvest -- export --format csv,xlsx     # both formats
npm run harvest -- export --out /some/dir       # alternate output root
npm run harvest -- export --no-bom              # omit UTF-8 BOM from CSVs
```

Writes the analysis tables (works, mentions — one row per mention, counts, coverage) as
CSV/XLSX with a UTF-8 BOM by default so Excel opens them cleanly.

### `coverage` — per-work coverage report

```bash
npm run harvest -- coverage                     # → out/csv/coverage.csv
```

### `compact` — compact JSONL state

```bash
npm run harvest -- compact
```

Dedupes and sorts the JSONL state files; archives and keeps the last 2 generations
(`RAW_KEEP`).

## Workflows

### First full run

```bash
npm run harvest -- init --manifest "Daftar_Guru_Besar_UNPAD (2).xlsx"
npm run harvest -- verify
npm run harvest -- works
npm run harvest -- enrich --provider plumx
# when keys arrive:
npm run harvest -- enrich --provider altmetric
npm run harvest -- enrich --provider dimensions
npm run harvest -- export
npm run harvest -- coverage
```

### Resume after interruption

Just re-run the same command — fresh jobs are skipped (`REFRESH_DAYS`), failed jobs retry,
and mention dedupe keys guarantee no duplicates. `--force` overrides freshness.

### Periodic refresh

Re-run `works` + `enrich --provider <p>` weekly; jobs older than `REFRESH_DAYS` are
refetched. PlumX `refresh_date` lets you detect whether metrics actually changed.

## Configuration

All settings come from `config.env` (see `config.env.example`). Copy it and fill it in:

```bash
cp config.env.example config.env
```

### Credentials — how to get each key

**Nothing is strictly mandatory to run the tool.** What each unlock:

- `USER_AGENT` — the only thing you should always fill in (your real contact e-mail);
  it identifies every HTTP request.
- PlumX — works with **no key at all**, so `enrich --provider plumx` runs out of the box.
- `ALTMETRIC_KEY` — required only when you run `enrich --provider altmetric` (without it
  that provider simply yields no data).
- `DIMENSIONS_KEY` — required only when you run `enrich --provider dimensions`.
- `ELS_API_KEY` (+ `ELS_INST_TOKEN` off-campus) — required only for Scopus-based `works`
  discovery; ORCID discovery still runs without it.

All keys are **optional**; the tool degrades gracefully (PlumX enrichment works with no
keys at all). See [07-ethics-and-terms.md](07-ethics-and-terms.md) for the terms attached
to each source.

| Variable | How to get it |
|---|---|
| `ELS_API_KEY` | Register a free API key at the Elsevier developer portal (<https://dev.elsevier.com>): log in with your institutional e-mail, *My API Key → Create Key*. Retrieval of Scopus metadata additionally requires an active **Scopus subscription** with verified entitlements on your key — check with your library. Weekly quotas: Author Search 5 000, Scopus Search 20 000 requests per key. |
| `ELS_INST_TOKEN` | An Elsevier institutional token (`X-ELS-Insttoken`) issued by your library/IT. Only needed **off-campus** (i.e. when your requests don't originate from your institution's IP range); leave empty otherwise. |
| `ALTMETRIC_KEY` | Apply to Digital Science's **SRAD** program (Scientometric Researcher Access to Data) — free for non-commercial scientometric research: <https://www.altmetric.com/research-access/>. The default tier is **Counts Only**; Full Access (fetching posts) is granted on review. Access is **time-limited (max 6 months)** and requires attribution. Schedule your full harvest inside that window. |
| `DIMENSIONS_KEY` | Same SRAD application — one submission can cover Altmetric and Dimensions. Dimensions is subscription-based; the SRAD grant covers research use of the Analytics API. Note the API is explicitly *not* for bulk data; this tool batches 50 DOIs per request and throttles below the 30 req/min IP limit. |
| `USER_AGENT` | Nothing to acquire — but **you must set a real contact e-mail** (e.g. `ResearchHarvester/0.1 (dissertation; your.name@university.edu)`). It identifies every HTTP request the tool makes and is the honest-identification policy the politeness layer relies on. |

PlumX needs **no key** — the project uses the PlumX artifact API (`plu.mx/api/v1`), not
the official Elsevier PlumX API (which returns aggregate counts only and requires a
Scopus entitlement). See [07-ethics-and-terms.md](07-ethics-and-terms.md) for the
permission status.

### Provider behaviour switches

| Variable | Values | Meaning |
|---|---|---|
| `ALTMETRIC_TIER` | `auto` (default) · `full` · `counts` | `auto` tries the Details API fetch and falls back to counts-only on 403; `full` requires the fetch (needs Full Access); `counts` never fetches. |
| `DIMENSIONS_API` | `auto` (default) · `analytics` · `cris` | Which Dimensions endpoint to use; `auto` tries analytics then cris. |
| `DOCUMENT_TYPES` | `article` (default) · `article,review` · `all` | Which publication types `works` discovers. |
| `*_ENABLED` (`PLUMX_ENABLED`, `ALTMETRIC_ENABLED`, `DIMENSIONS_ENABLED`) | `true`/`false` (default `true`) | Toggle individual providers without deleting their keys. |

### Politeness and state settings

The defaults in `config.env.example` match the politeness spec (serial requests,
per-provider minimum delay + jitter, a long rest every N requests, adaptive slowdown on
429, `Retry-After` honoured) — change them only downward-with-care:

| Variable | Default | Meaning |
|---|---|---|
| `PLUMX_DELAY_MS` / `ALTMETRIC_DELAY_MS` / `DIMENSIONS_DELAY_MS` / `SCOPUS_DELAY_MS` | 1200 / 1500 / 2500 / 700 | Minimum delay (ms) between the starts of two consecutive requests, per provider. |
| `HTTP_JITTER_MS` | 800 | Extra random jitter (ms) added on top of each delay. |
| `HTTP_REST_EVERY` / `HTTP_REST_MS` / `HTTP_REST_JITTER_MS` | 30 / 8000 / 7000 | Longer rest (ms ± jitter) every N requests. |
| `DIMENSIONS_BATCH_SIZE` | 50 | DOIs per Dimensions request. |
| `REFRESH_DAYS` | 7 | Jobs older than this are refetched on the next enrich run. |
| `RAW_KEEP` | 2 | How many raw payloads per work × provider are kept on compaction. |

### Other endpoints and manifest defaults

| Variable | Default | Meaning |
|---|---|---|
| `PLUMX_BASE` | `https://plu.mx/api/v1` | PlumX artifact API base URL. |
| `DIMENSIONS_BASE_ANALYTICS` / `DIMENSIONS_BASE_CRIS` | `https://app.dimensions.ai` / `https://cris-api.dimensions.ai` | Dimensions endpoint base URLs. |
| `MANIFEST_FILE` / `MANIFEST_SHEET` / `MANIFEST_HEADER_ROW` | `Daftar_Guru_Besar_UNPAD (2).xlsx` / `Top 2% Scientists 2026` / `4` | Workbook ingested by `init`/`manifest` (overridable with CLI flags). |
| `VERIFY_DOI` / `VERIFY_ORCID` | `10.1038/nature14539` / `0000-0002-1825-0097` | Known-good targets used by `verify`. |

### Not in `config.env`

Two settings are read straight from `process.env` (set them in your shell, or when
running npm scripts — they are **not** picked up from `config.env`):

- `HARVEST_ROOT` — data-root directory for the harvest; defaults to the current working
  directory (`src/fs/paths.ts`).
- `LOG_LEVEL` — pino log level for the file logs under `logs/`; defaults to `info`.

## Testing

```bash
npm test            # vitest, no network: fixtures + scripted fetch
```

Tests cover: identifier normalisation, JSONL state/locks/compaction, manifest parsing
(including the real workbook layout), the PlumX client quirks (body-level 404,
`page_total` semantics, pagination, id fallback), enrichment lifecycle (records, counts,
mentions, backfill, idempotency), Altmetric tier fallback, Dimensions batching, and the
throttle timing behaviour.

---

Data dictionary: [05-data-dictionary.md](05-data-dictionary.md) · Troubleshooting: [09-troubleshooting.md](09-troubleshooting.md)
