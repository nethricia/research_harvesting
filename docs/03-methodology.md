# 03 — Methodology

How works are discovered, matched, normalised and reported — with the caveats a researcher
needs before analysing the output.

## 1. Cohort definition

Authors come from an Excel manifest (`Daftar_Guru_Besar_UNPAD (2).xlsx`, sheet
`Top 2% Scientists 2026`, header row 4, 19 records). Each row must carry an ORCID iD and/or
a Scopus Author ID; faculty (`Fakultas`) and status (`Status Jabatan`) are carried as
metadata. Validation rejects malformed ORCID checksums (ISO 7064 MOD 11-2), non-digit
Scopus IDs, and duplicate rows (conflicts are reported, first occurrence wins).

## 2. Work discovery

For each author:

1. **ORCID works** — `pub.orcid.org/v3.0/{orcid}/works`; one call returns the whole list.
   Filtered client-side by ORCID work type per `DOCUMENT_TYPES` (`journal-article` under the
   default `article`). Only DOI-bearing works are kept as mergeable candidates.
2. **Scopus documents** — `AU-ID(n)` + document-type filter, `view=STANDARD`, 200/page,
   cursor-paginated to the end of the list. Every entry carries at least an EID.

## 3. Work matching — identifiers, never titles

Candidates are merged into canonical works by identifier precedence:

| Priority | Scheme | Normalisation |
|---|---|---|
| 1 | **DOI** | lowercase; strip `https://doi.org/`, `http://dx.doi.org/`, `doi:`; decode `%2F`; trim trailing `.` |
| 2 | **PMID** | digits only |
| 3 | **Scopus EID** | `2-s2.0-` form |
| 4 | title + year | **review only — never auto-merged** |

Rules implemented in `WorkIndex` (`src/pipeline/workIndex.ts`):

- A candidate matches if *any* of its identifiers already exists (DOI first, then PMID, then
  EID); otherwise a new work is created.
- Matching merges all of the candidate's identifiers onto the matched work.
- A candidate whose PMID (say) resolves to a *different* work than its DOI produces a
  recorded **conflict**; the DOI match wins and the conflicting identifier is left untouched.
- Metadata merge: Scopus values win (curated); ORCID/PlumX fill blanks only.
- Works with **no** DOI/PMID/EID (e.g. ORCID-only entries) are not created as works; they
  are counted as `no_identifier` and logged, because no provider can be queried for them.

**Why titles are excluded:** the same article appears with different case, punctuation,
HTML entities, subtitles, and translations across providers; title matching is the classic
source of false merges in bibliometric pipelines. Cross-provider title matching is deferred
to a manual review queue.

### Known identity caveats

- Scopus author profiles **split and merge** over time; one ORCID iD may map to several
  Scopus IDs (all are linked and kept).
- ORCID records may be incomplete (missing works, missing DOIs) or contain claimed works
  with wrong DOIs. ORCID-only candidates without identifiers are counted, not silently
  dropped.
- Preprints and published versions have **different DOIs** and are *not* merged (by design);
  a future `work_group_id` can link them.

## 4. Coverage tiers

Every work × provider gets exactly one current `provider_records` row with a tier:

| Tier | Meaning |
|---|---|
| `mention` | mention-level rows were retrieved (PlumX evidence groups / Altmetric posts) |
| `count` | the provider has the work but only aggregate counts are available (or the Altmetric tier is counts-only) |
| `none` | the provider has no record for any of the work's identifiers (HTTP-level *or body-level* 404) |
| `error` | the request failed (network/quota); retried on the next run |

`none` is a legitimate research finding (no PlumX coverage), not a failure.

## 5. Mention normalisation

| Field | Rule |
|---|---|
| `source_type` | Group key mapped to a canonical vocabulary: `news, blog, wikipedia, policy, patent, clinical_guideline, peer_review, reddit, social, video, podcast, qa, other` |
| `source_subtype` | The provider's native key (`news`, `blog`, `policy_citation`, `cited_by_msm_count`, …) — kept verbatim |
| `url` | The mention's **own** link only (`title.link` for PlumX, `url`/`page_url` for Altmetric). The outlet's homepage link is *not* the mention and is deliberately not used as `url` |
| `url_canonical` | Lowercased host, `www.` stripped, tracking params (`utm_*`, `fbclid`, `gclid`, `ref`, …) dropped, fragment dropped, trailing slash trimmed |
| `outlet` | PlumX `source.label` / Altmetric `author.name` |
| `outlet_domain` | Host of the canonical URL (fallback: outlet link) |
| `posted_at` | PlumX `create_date` (epoch ms) or Altmetric `posted_on` → ISO 8601 |
| `provider_mention_id` | PlumX evidence UUID (stable across runs) / SHA-256 of `(provider, type, url, posted_on, title)`; Altmetric Twitter uses `tw:{tweet_id}` |

### Dedupe

- Within and across runs, mentions are unique per `(provider, provider_mention_id)`.
- PlumX UUIDs make re-harvesting idempotent — a refetch adds zero new rows.
- **Providers are never merged**: a story covered by both PlumX and Altmetric produces two
  rows (they are independent datasets). Use `url_canonical` to study overlap.

## 6. Counts normalisation

Counts are stored as **long-format rows**, one per (work × provider × category × metric ×
source):

| Provider | Rows produced |
|---|---|
| PlumX | Category totals (`PLUM_PRINT_*`) **and** the full `sort_count` breakdown (e.g. `READER_COUNT` → per-Mendeley source; `CITED_BY_COUNT` → Scopus/CrossRef) |
| Altmetric | `ATTENTION_SCORE` (category `attention`), `READERS_COUNT` (capture), `cited_by_*` fields (>0 only) |
| Dimensions | `CITED_BY_COUNT`, `RELATIVE_CITATION_RATIO`, `ALT_METRIC` (score via Dimensions) |

The native metric name is always preserved in `metric`; the canonical `category` is
derived. This makes provider comparison a simple `group by` in your analysis tool.

## 7. Time and reproducibility

- Every count/mention/record row carries `fetched_at`.
- PlumX additionally provides `refresh_date` (the metrics as-of date) → stored as `as_of`.
  Altmetric/Dimensions have no per-record as-of; `fetched_at` is the observation time.
- Provider records are **snapshots**: each run appends; analysis uses the latest row per
  (work, provider). Raw payloads are archived under `data/raw/` with retention `RAW_KEEP`.
- Counts drift over time — always report the observation window in any output.

## 8. Caveats for analysis

1. **Coverage bias.** PlumX/Altmetric index primarily DOI-bearing, English-leaning,
   journal-published outputs. Non-DOI outputs are absent by construction here.
2. **News without URLs.** Many PlumX news mentions (e.g. NewsRx aggregators) have outlet +
   headline + snippet + date but no direct link.
3. **No Twitter anywhere** (removed from PlumX in Aug 2023; stripped by Altmetric).
4. **One work, many authors.** Use `work_authors` for attribution; per-author fan-out files
   are produced at export.
5. **Overlapping providers.** PlumX `mention` counts (253 for the Deep Learning paper) are
   the sum of source-level counts; Altmetric's `score` is a weighted, capped composite —
   they are not comparable, by design.
6. **Article-only default.** Reviews (`re`), conference papers, and chapters are excluded
   under `DOCUMENT_TYPES=article`; enable `article,review` before comparing against
   Scopus author document counts.

---

Next: [04-architecture.md](04-architecture.md) · Data dictionary: [05-data-dictionary.md](05-data-dictionary.md)
