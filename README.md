# research_harvesting

Harvest **article-level altmetrics** — especially *mention evidence*: where research is
picked up **outside traditional citation channels** (news media, blogs, Wikipedia, policy
documents, patents, clinical guidelines) — for a defined cohort of academic authors.

Built as a Node.js CLI with **no database**: Excel manifest in → plain JSONL working state →
CSV/XLSX analysis files out. Every raw provider response is archived so every number is
traceable and the export is reproducible.

## What it does

```
Excel manifest (authors + ORCID + Scopus ID)
      │
      ▼  discover
ORCID works + Scopus documents  ──merged on DOI→  canonical works
      │
      ▼  enrich (serial, throttled, human-paced)
PlumX      → counts + MENTION evidence (news, blogs, Wikipedia, policy, patents, clinical)
Altmetric  → attention score + posts (when the API tier allows)
Dimensions → metadata + citations + Altmetric score (batched)
      │
      ▼  export
CSV / XLSX: works, mentions (per mention!), counts, coverage
```

## Data sources

| Source | Role | Mention-level? |
|---|---|---|
| **PlumX** (artifact API behind the details page) | primary | ✅ verified live |
| Altmetric (Details Page API, SRAD) | supplementary | ✅ if Full Access tier granted (counts-only fallback built in) |
| Dimensions (Analytics/CRIS) | supplementary | ❌ (metadata, citations, score) |
| Scopus · ORCID | identity & works discovery | ❌ |

## Status

| Phase | Scope | Status |
|---|---|---|
| 0–1 | skeleton, manifest parser, JSONL state, access verification | ✅ |
| 2 | author → works discovery (ORCID + Scopus, DOI merge) | ✅ |
| 3–4 | PlumX counts + mention evidence | ✅ verified live |
| 5–6 | Altmetric + Dimensions enrichment | ✅ code+tests done; live run pending keys |
| 7–8 | CSV/XLSX export, coverage report, compaction | ✅ |

81 tests (no network needed). Spec with acceptance criteria: [docs/spec/build-spec.md](docs/spec/build-spec.md).

## Quick start

```bash
npm install
cp config.env.example config.env    # add keys + your contact email in USER_AGENT
npm run harvest -- init --manifest "Daftar_Guru_Besar_UNPAD (2).xlsx"
npm run harvest -- verify
npm run harvest -- works
npm run harvest -- enrich --provider plumx
npm run harvest -- status
npm run harvest -- export                # CSV/XLSX analysis files → out/
npm run harvest -- coverage              # per-work coverage report
npm run harvest -- compact               # dedupe + sort JSONL state
```

Pilot cohort: 19 Universitas Padjadjaran researchers (World's Top 2% Scientists 2026).

## Documentation

For researchers who want to understand, replicate or extend this work — start with the
[documentation index](docs/index.md):

| Doc | |
|---|---|
| [Overview](docs/01-overview.md) | research background, why PlumX is primary, design principles |
| [Data sources](docs/02-data-sources.md) | verified endpoints, payload examples, quirks, limits |
| [Methodology](docs/03-methodology.md) | identifier matching, normalisation, coverage tiers, analysis caveats |
| [Architecture](docs/04-architecture.md) | pipeline, JSONL state model, the politeness/throttle layer |
| [Data dictionary](docs/05-data-dictionary.md) | every state/output file, column by column |
| [Usage](docs/06-usage.md) | setup, CLI reference, workflows |
| [Ethics & terms](docs/07-ethics-and-terms.md) | ToS notes per source, permission status, publication guidance |
| [Extending](docs/08-extending.md) | add a provider/format, scale limits, roadmap |
| [Troubleshooting](docs/09-troubleshooting.md) | common errors |

## Good practice baked in

- **Politeness layer**: strictly serial requests, ≥1.2–2.5 s delay per provider + jitter,
  a longer rest every 30 requests, adaptive slowdown on 429, `Retry-After` always honoured,
  honest `User-Agent`.
- **Tiered capture**: mention-level data when a source provides it; aggregate counts when it
  doesn't; every work × provider records a `coverage_tier` (`mention`/`count`/`none`/`error`).
- **DOI as the join key** — titles are never auto-matched.
- **Respect for terms**: PlumX permission requested; aggregates (not raw dumps) are what
  gets published — see [Ethics & terms](docs/07-ethics-and-terms.md).
