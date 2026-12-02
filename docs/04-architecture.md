# 04 — Architecture

```
authors.xlsx
    │  manifest parser (aliases, checksums, conflicts)
    ▼
[identity]  ORCID works  +  Scopus AU-ID documents (cursor-paginated)
    │       → works.jsonl, identifiers.jsonl, work_authors.jsonl
    ▼
[enrich]    plumx     → provider_records + counts + mentions (+ biblio backfill)
    │       altmetric → provider_records + counts + posts (tier-aware)
    │       dimensions→ provider_records + counts + altmetric_id bridge (batched)
    ▼
[normalise] canonical source types, URLs, outlets, ISO dates, dedupe
    ▼
JSONL state → (Phase 7) CSV / XLSX export
```

## Module map

```
src/
├── index.ts                    # CLI wiring (commander)
├── config.ts                   # config.env + env, zod-validated
├── commands/                   # CLI implementations (thin)
│   ├── init.ts manifest.ts verify.ts status.ts enrich.ts planned.ts
├── fs/
│   ├── paths.ts                # project paths (HARVEST_ROOT or cwd)
│   ├── jsonl.ts                # append / replay / atomic-write / count
│   └── state.ts                # StateStore: meta.json counters, lock, compact
├── http/client.ts              # politeness layer (see below)
├── providers/
│   ├── plumx/      client.ts normalize.ts
│   ├── altmetric/  client.ts normalize.ts
│   ├── dimensions/ client.ts
│   ├── scopus/     client.ts
│   └── orcid/      client.ts
├── pipeline/
│   ├── discoverWorks.ts        # Phase 2 orchestration
│   ├── enrichPlumx.ts          # Phase 3+4
│   ├── enrichAltmetric.ts      # Phase 5
│   ├── enrichDimensions.ts     # Phase 6
│   └── worksState.ts           # shared loaders/job helpers
├── state/models.ts             # canonical row types
└── util/                       # normalise, csv, rawArchive, log
```

**Design rule:** providers are transport + parsing only (`client.ts` = I/O, `normalize.ts` =
pure functions); pipelines orchestrate state. Every pure function is unit-testable without
network; tests inject a scripted `fetch`.

## State model (no database)

Working state is append-mostly JSONL under `data/state/`, replayed into memory at startup:

| File | Semantics | Key (dedupe) |
|---|---|---|
| `authors.jsonl` | authoritative from the manifest — rewritten atomically | `author_key` |
| `works.jsonl` | derived merge state — rewritten atomically | `work_id` |
| `identifiers.jsonl` | derived index — rewritten atomically | `scheme:value` |
| `work_authors.jsonl` | links — appended once per (work, author) | `work_id:author_id` |
| `discovery.jsonl` | per-author discovery markers (last wins) | `author_key` |
| `provider_records.jsonl` | **snapshots** — appended per run | `work_id:provider` (latest wins) |
| `mentions.jsonl` | appended, unique per key | `provider:provider_mention_id` |
| `counts.jsonl` | appended per snapshot | `record_id:category:metric:source` |
| `jobs.jsonl` | checkpoint ledger (last wins) | `work_id:provider:scope` |
| `runs.jsonl` | one row per command run | `run_id` |
| `meta.json` | schema version + ID counters (atomic writes) | — |

- **IDs** (`author`, `work`, `record`, `mention`, `count`, `run`) are allocated by the
  harvester and persisted immediately in `meta.json`, so a work discovered without a DOI can
  gain one later without re-keying.
- **Lock**: `data/state/.lock` prevents two concurrent writers; stale locks (>6h) are
  taken over with a warning.
- **Compaction** (`store.compact`) rewrites a file keeping the last line per key; planned as
  a CLI command in Phase 8.

### Job checkpointing

Every enrichment step is a job keyed `(work_id, provider, scope)`:

- PlumX scopes: `artifact`, `evidence:news`, `evidence:blog`, … (one per group)
- Altmetric scopes: `counts`
- Dimensions scopes: `batch`

Fresh jobs (`done`/`no_data` within `REFRESH_DAYS`) are skipped — that is what makes
re-runs idempotent and refreshes cheap. `error` jobs carry `next_retry_at`.
`skipped` jobs (e.g. work without DOI) are retried on later runs, so adding a DOI later
picks the work up automatically.

## The politeness layer

All provider traffic goes through `HttpClient` (`src/http/client.ts`):

| Mechanism | Default | Purpose |
|---|---|---|
| Strictly serial requests | 1 in flight | no parallel bursts |
| `*_DELAY_MS` per provider | PlumX 1200 · Altmetric 1500 · Dimensions 2500 · Scopus 700 | minimum gap between request **starts** |
| `HTTP_JITTER_MS` | 800 | randomized extra delay — intervals are never machine-regular |
| `HTTP_REST_EVERY` / `HTTP_REST_MS` (+jitter) | 30 / 8000±7000 | longer pause after N requests (burst-and-rest) |
| Adaptive slowdown | ×1.5 per 429/5xx, cap ×8; decay ×0.85 per success | back off when the server pushes back |
| `Retry-After` / `X-RateLimit-Reset` | always honoured before standard backoff | respect explicit limits |
| Timeout | 30s (AbortController) | no hung requests |
| Descriptive `User-Agent` | from `USER_AGENT` | identify honestly |

A run of 46 works × ~3 requests at the default PlumX pacing takes ~3 minutes — deliberate.

## Error taxonomy

| Condition | Classification | Effect |
|---|---|---|
| PlumX body `errorCode=NOT_FOUND` (HTTP 200) | `no_data` | provider_record tier `none`; not an error |
| Altmetric/Dimensions 404 | `no_data` | same |
| Altmetric fetch 403 | tier fallback | one log line; run continues counts-only |
| 429 / 5xx | retryable | adaptive slowdown + backoff, up to 3 retries |
| 401/403 (Elsevier, Altmetric counts, Dimensions auth) | fatal for the provider | clear error; run stops |
| Work without usable identifier | `skipped` job | counted; retried later when identifiers change |

## Raw payload archive

Every provider response used to derive state is archived:
`data/raw/{provider}/{work_id|batch}/{name}-{timestamp}.json` containing the request URL,
timestamp, HTTP status and the parsed body (or truncated text for non-JSON). Retention
`RAW_KEEP` per name prefix. This is what makes any number in the outputs traceable to the
exact bytes the provider returned.

---

Next: [05-data-dictionary.md](05-data-dictionary.md) · Usage: [06-usage.md](06-usage.md)
