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

### Planned (Phase 7+)

`export` (CSV/XLSX), `coverage`, `compact`.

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
```

### Resume after interruption

Just re-run the same command — fresh jobs are skipped (`REFRESH_DAYS`), failed jobs retry,
and mention dedupe keys guarantee no duplicates. `--force` overrides freshness.

### Periodic refresh

Re-run `works` + `enrich --provider <p>` weekly; jobs older than `REFRESH_DAYS` are
refetched. PlumX `refresh_date` lets you detect whether metrics actually changed.

## Configuration

All settings come from `config.env` (see `config.env.example`): provider delays and the
politeness pattern, `DOCUMENT_TYPES`, `ALTMETRIC_TIER` (`auto|full|counts`),
`DIMENSIONS_API` (`auto|analytics|cris`), `REFRESH_DAYS`, `RAW_KEEP`, and `USER_AGENT`
(**set a real contact email — it identifies every request**).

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
