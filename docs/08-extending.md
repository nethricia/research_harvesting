# 08 — Extending

## Adding a data source

A provider is two files plus pipeline wiring:

1. **`src/providers/<name>/client.ts`** — transport + parsing.
   - Constructor takes `{ base, http: HttpClient }` (+ auth fields).
   - Every request goes through the injected `HttpClient` (inherits the politeness layer —
     never bypass it).
   - Track `lastRaw: HttpResult | null` (for fixture capture and raw archive).
   - Return a discriminated result: `{ kind: "ok", data } | { kind: "not_found" } | { kind: "forbidden" } | { kind: "missing_key" } | { kind: "error", status, message }`.
   - **Never trust HTTP status alone** — PlumX returns errors as HTTP 200.
2. **`src/providers/<name>/normalize.ts`** — pure functions mapping payload →
   `ProviderRecordRow` / `MentionRow` / `CountRow` (see `state/models.ts`). Keep the
   provider's native metric/group names in `metric`/`source_subtype`; map to canonical
   `category`/`source_type` (spec §8).
3. **`src/pipeline/enrich<Name>.ts`** — orchestration:
   - Load works/identifiers/jobs via `pipeline/worksState.ts` helpers.
   - Jobs keyed `(work_id, provider, scope)`; check `jobFresh(job, cfg.REFRESH_DAYS)`.
   - `markJob` after every step; `recordProviderRow` per snapshot; `saveRaw` every response.
   - Append a `runs.jsonl` row with request counts.
4. Wire into `src/commands/enrich.ts` (dispatch) and add config vars to `src/config.ts` +
   `config.env.example`.
5. Tests: `tests/<name>.test.ts` with `fakeFetch` — cover ok / not_found / 403 / quota
   paths and idempotent re-runs.

## Adding an output format

Phase 7's `export` command reads the JSONL state and writes `out/`:

- Reuse `util/csv.ts` (BOM handling, quoting) for CSV.
- XLSX via `exceljs` streaming writer: sheet name ≤ 31 chars, split sheets at 1,048,576
  rows, truncate cells at 32,000 chars, ISO date strings.
- Keep the denormalised columns (`doi`, `work_title`, `author_keys`) so analysts need no
  joins.

## Scale guidance

| Cohort size | State | Notes |
|---|---|---|
| ≤ 100 authors | JSONL replay in memory (current design) | trivial |
| ≤ ~200k works / ~2M rows | still fine on a 4 GB heap | run `compact` after big batches |
| beyond | shard by author cohort (`--author` ranges) or revisit the no-DB decision | documented in spec §5 |

Request budget at default pacing (Politeness layer): PlumX ~30–45 req/min → ~2,000 works
(3 requests each) ≈ 1.5–2 h. Scopus Search quota 20k/week ≈ 4,000 authors per week at
1 page each.

## Roadmap / future work

| Item | Notes |
|---|---|
| Phase 7 — `export` + `coverage` | CSV/XLSX from JSONL; coverage report per work/provider |
| Phase 8 — `compact` CLI, scheduler | weekly refresh cron; compaction after full runs |
| Review types | `DOCUMENT_TYPES=article,review` — one config change; reviews often carry the richest mention data |
| News-URL enrichment | PlumX news mentions often lack links; a title-search stage (e.g. GDELT DOC 2.0, free) with `url_source` + match-confidence columns is the planned approach |
| Cross-provider overlap study | `url_canonical` already enables PlumX↔Altmetric mention matching |
| `work_group_id` | link preprints to published versions |
| Google Sheets output | the audience is spreadsheet-first; XLSX already covers it |

---

Back to [index.md](index.md)
