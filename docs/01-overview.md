# 01 — Overview

## What this project is

A Node.js command-line tool that harvests **article-level altmetrics** for a defined cohort
of authors, with a priority on **PlumX mention evidence**: the record of where research was
picked up *outside* traditional citation channels — news outlets, blogs, Wikipedia, policy
documents, patents, clinical guidelines.

The pipeline:

1. Reads an **Excel manifest** of authors (ORCID iD and/or Scopus Author ID).
2. **Discovers each author's works** via the ORCID public API and the Scopus Search API.
3. **Enriches every work** with PlumX (counts + mention evidence), Altmetric (score +
   posts) and Dimensions (metadata + citations), each behind a feature flag.
4. Writes everything to **plain files** (JSONL working state → CSV/XLSX outputs), with no
   database — so every intermediate result is inspectable and the export is reproducible.

## Research background

**Altmetrics** complement traditional citation counts with online activity around research
outputs. PlumX groups them into five categories:

| Category | What it measures | Examples |
|---|---|---|
| **Citations** | Formal references | Scopus, CrossRef, policy citations, patent families, clinical guidelines |
| **Usage** | Reading / viewing | Abstract views, link-outs, downloads |
| **Captures** | Saving for later | Mendeley readers, bookmarks |
| **Mentions** | Real engagement | News articles, blog posts, Wikipedia references |
| **Social media** | Sharing / discussion | Facebook shares, Reddit posts |

For this project the interesting signal is the **mention level**: *which* outlet, *which*
article, *when* — not just how many. Two providers expose mention-level data:

- **PlumX** — its artifact details page (`plu.mx/plum/a/?doi=…`) renders mention evidence;
  the page is backed by an internal JSON API (`plu.mx/api/v1/...`) that returns structured,
  paginated mention records. This is the project's **primary** dataset.
- **Altmetric** — the Details Page API `fetch` endpoint returns full posts (title, URL,
  author, date) when the key's tier allows it. Access is via application (SRAD); a
  counts-only tier is a supported fallback. **Supplementary.**

**Dimensions** adds no mention data; it supplies metadata, its integrated Altmetric score
and field-normalised citations. **Scopus** and **ORCID** are used for identity/works
discovery only.

### Why PlumX first?

- Mention evidence exists and is reachable without an API key.
- The official Elsevier PlumX API returns **aggregate counts only** — no mention rows — so
  the internal artifact API is the only compliant-access route to mention evidence.
- Altmetric's mention-level `fetch` tier requires an application that may be declined; the
  tool degrades to counts-only automatically.

## Pilot cohort

19 researchers from Universitas Padjadjaran, drawn from the *World's Top 2% Scientists 2026*
list (Stanford/Elsevier), with both Scopus Author IDs and ORCID iDs
(`Daftar_Guru_Besar_UNPAD (2).xlsx`, sheet `Top 2% Scientists 2026`).
The design scales to hundreds of authors without rework.

## Design principles

| Principle | Why |
|---|---|
| **No database** | JSONL state + CSV/XLSX outputs are portable, inspectable, and good to ~200k works |
| **Reproducible** | Every raw provider payload is archived; every count carries `fetched_at` and (where the provider gives it) an `as_of` date |
| **Politeness-first** | Strictly serial requests, minimum delay + jitter per provider, periodic rest, adaptive slowdown on 429 — see [04-architecture.md](04-architecture.md#the-politeness-layer) |
| **Tiered capture** | Mention-level when available; aggregate count when not; a work is never dropped |
| **DOI as the join key** | Titles are never used for automatic matching (review-only) — see [03-methodology.md](03-methodology.md) |
| **Honest coverage** | Every work × provider records a `coverage_tier`: `mention` \| `count` \| `none` \| `error` |

## Status (2026-12-02)

| Phase | Scope | Status |
|---|---|---|
| 0–1 | Access verification, skeleton, manifest parser, JSONL state, CSV export | ✅ done |
| 2 | Identity & work discovery (ORCID + Scopus) | ✅ done |
| 3–4 | PlumX artifact/counts + mention evidence | ✅ done |
| 5 | Altmetric counts + posts | ✅ done (needs key for live run) |
| 6 | Dimensions batch enrichment | ✅ done (needs key for live run) |
| 7 | CSV/XLSX export + coverage report | planned |
| 8 | Scheduler, compaction, scale-out | planned |

70 tests, no network required (`fixtures/` + fake fetch).

---

Next: [02-data-sources.md](02-data-sources.md) · Usage: [06-usage.md](06-usage.md)
