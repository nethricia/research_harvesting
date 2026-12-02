# 02 — Data sources

Everything below was verified against live responses between 2026-12-01 and 2026-12-02.
Endpoint quirks are encoded in the provider clients under `src/providers/`.

## Summary

| Source | Role | Auth | Mention-level? | Key limit | Status |
|---|---|---|---|---|---|
| **PlumX** (internal artifact API) | **Primary**: counts + mention evidence | none | ✅ | unpublished — self-throttled | ✅ verified |
| PlumX (official Elsevier API) | Aggregate counts only | API key + Scopus entitlement | ❌ | weekly quota | available but insufficient |
| **Altmetric** Details Page API v1 | Supplementary: score + posts | key (SRAD application) | ✅ (`fetch` tier) | IP rate limit / tier | key pending |
| **Dimensions** Analytics/CRIS | Supplementary: metadata + citations + score | key (Digital Science) | ❌ | 30 req/min per IP | key pending |
| **Scopus** Search/Author | Identity + works | API key (+ insttoken off-campus) | ❌ | 5k–20k/week | ✅ verified |
| **ORCID** Public API v3 | Identity + works | none | ❌ | 25k reads/day per IP | ✅ verified |

---

## PlumX — internal artifact API (primary)

The artifact details page (`https://plu.mx/plum/a/?doi=…`) is a React shell backed by an
undocumented JSON API:

```
GET https://plu.mx/api/v1/artifact/{idType}/{idValue}
GET https://plu.mx/api/v1/artifact/{idType}/{idValue}/metricsEvidence?size=1     # discovery
GET https://plu.mx/api/v1/artifact/{idType}/{idValue}/metricsEvidence/{group}?offset={n}&size={s}
```

### Identifier types

| Type | Works | Notes |
|---|---|---|
| `doi` | ✅ | preferred; send raw in the path (slashes preserved) |
| `pmid` | ✅ | fallback |
| `elsevierId` | ✅ | value like `2-s2.0-84930630277` |
| `scopus_id`, `scopusId`, `eid`, `pmcid`, `isbn` | ❌ | returned `NOT_FOUND` in tests |

### Artifact response (verified example, `10.1038/nature14539`)

```jsonc
{
  "identifier": { "doi": [{"link": "http://doi.org/10.1038/nature14539", "value": "…"}],
                  "pmid": [...], "url_id": [...] },
  "bibliographic_data": { "artifact_title": "Deep learning", "publication_title": "Nature",
                          "issn": "00280836", "volume": "521", "issue": "7553",
                          "publication_date": "2015-05-27T00:00:00" },
  "plum_print_counts": { "capture": {"total":57780}, "citation": {"total":83983},
                         "social_media": {"total":1959}, "mention": {"total":253} },
  "sort_count": { "mention": { "count_types": [
      {"name":"NEWS_COUNT","total":157,"sources":[{"name":"NEWS","total":157}]},
      {"name":"REFERENCE_COUNT","total":66,"sources":[...]},          // Wikipedia per language
      {"name":"ALL_BLOG_COUNT","total":30,"sources":[...]} ]},
    "citation": { "count_types": [
      {"name":"CITED_BY_COUNT","total":83646,"sources":[{"name":"Scopus",...}]},
      {"name":"POLICY_CITED_BY_COUNT","total":223}, {"name":"PATENT_FAMILY_COUNT","total":109},
      {"name":"CLINICAL_CITED_BY_COUNT","total":5} ]},
    "capture": {...}, "social_media": {...} },
  "most_recent_metrics_evidence": { "news": {...}, "blog": {...} },
  "refresh_date": "30 Nov 2026",     // the metrics as-of date
  "id": "3dowW6_bqC9LDd8bR1TGapEAIyMNgGcHa7SexCzhYBQ"  // opaque artifact id
}
```

### Evidence groups (mention-level)

Group keys: `news`, `blog`, `wikipedia`, `policy_citation`, `patents`, `clinical_citation`.
Each response page:

```jsonc
{ "news": {
    "metric_counts": {"name":"NEWS_COUNT","total":157,"sources":[…]},
    "ref_id_total": 13,          // distinct citing URLs
    "artifacts": [ { "id": "4ff5537b-…", "create_date": 1726660800000,
                     "title": {"label": "…", "link": ""},
                     "source": {"label": "Chemicals & Chemistry Daily", "link": "…"},
                     "snippet": "…", "ref_id": {"type":"url","value":"10.1038/nature14539."} } ],
    "page_size": 30, "page_total": 30, "offset": 0, "total": 157 } }
```

### Verified quirks (encoded in the client)

| Quirk | Handling |
|---|---|
| **Errors are HTTP 200** with `{"errorCode":"NOT_FOUND","isSuccess":false,"httpStatus":404}` | Parse the body; never trust the status code |
| **`page_total` is the row count on the current page**, not the page count | Paginate against `total`; stop when `offset >= total` or a short page returns |
| **`size` accepts large values** (verified 1000) | Use 200 per page |
| **News items often have no link** (`title.link` is `""`) | Keep the row; `url=null`, outlet/snippet/date preserved |
| **Twitter absent; Facebook aggregate-only** | Don't expect tweet rows; `FACEBOOK_COUNT` survives in `sort_count` |
| **`refresh_date` format** `"30 Nov 2026"` | Parsed to ISO (`2026-11-30`) |
| No rate-limit headers | Self-throttled (see politeness layer) |
| `robots.txt` does **not** disallow `/api/v1/` or `/plum/a/` | ToS still applies — see [07-ethics-and-terms.md](07-ethics-and-terms.md) |

### Official Elsevier PlumX API (counts only, for comparison)

```
GET https://api.elsevier.com/analytics/plumx/{idType}/{idValue}
Headers: X-ELS-APIKey
```
Requires an active Scopus subscription on the key; returns the same category totals
(`count_categories[]`) but **no mention rows, no titles, no dates**. Documented idTypes:
`doi`, `elsevierId`, `elsevierPii`, `isbn`, `pmcid`, `pmid`.

---

## Altmetric — Details Page API v1 (supplementary)

```
GET https://api.altmetric.com/v1/{doi|pmid|arxiv|dimensions_publication_id|isbn|uri}/{value}?key=…
GET https://api.altmetric.com/v1/fetch/{doi|pmid|…}/{value}?key=…
```

- Key required for all endpoints; free for non-commercial research via **SRAD**
  (application review; access capped at 6 months).
- **Counts** endpoint: `score`, `cited_by_msm_count` (news), `cited_by_feeds_count` (blogs),
  `cited_by_policies_count`, `cited_by_wikipedia_count`, `cited_by_patents_count`,
  `cited_by_peer_review_sites_count`, `readers_count`, … Missing keys are omitted — never
  assume presence.
- **Fetch** endpoint returns full posts. The mention lists are nested under a top-level
  `posts` key: `{ …, posts: { news: [...], blogs: [...], policy: [...] } }`. Each post has
  `title`, `url`, `page_url`, `posted_on`, `summary`, `author{name,url}`, `collections`,
  `citation_ids`; `source` only for policy/guideline.
- **Twitter is content-stripped** (only `tweet_id`, `posted_on`, `license`, author handle,
  sentiment). No URL/text.
- **403 on `fetch`** = the key is a Counts-only tier → the tool falls back for the whole run
  (one refusal, never retried per work).
- Score is returned unrounded (a single tweet = `0.25`); Altmetric displays the ceiling.
- Rate limit headers: `X-HourlyRateLimit-*` / `X-DailyRateLimit-*`; 429 on excess.

---

## Dimensions — Analytics API / CRIS (supplementary)

Two-step auth (both surfaces, same paths, different host):

```
POST https://app.dimensions.ai/api/auth        {"key": "…"} → {"token": "…"}   # Analytics (preferred)
POST https://cris-api.dimensions.ai/api/auth                                    # CRIS (fallback)
POST {base}/api/dsl/v2                          Authorization: Bearer <token>
```

```
search publications
  where doi in ["10.…", "10.…"]
  return publications[id + doi + title + year + type + altmetric + altmetric_id
                      + times_cited + relative_citation_ratio + open_access + researchers]
```

- `altmetric` is the **Altmetric Attention Score** (same source as the Altmetric API, not an
  independent signal); `altmetric_id` links to the Altmetric record.
- Token valid ~2h; 30 requests/minute per IP; list filter (`in [...]`) verified.
- CRIS is versioned more slowly and omits faceting/expert identification (unused here).
- Not intended for bulk data or dashboards (Reasonable Use) — batches of 50 DOIs.

---

## Scopus — Search & Author APIs (identity only)

```
GET https://api.elsevier.com/content/search/author?query=ORCID(0000-…)          # resolve author
GET https://api.elsevier.com/content/search/scopus?query=AU-ID(n) AND (DOCTYPE(ar) OR PUBSTAGE(aip))&view=STANDARD&count=200&cursor=*
Headers: X-ELS-APIKey, X-ELS-Insttoken (off-campus), Accept: application/json
```

- `STANDARD` view returns `eid`, `prism:doi`, `dc:title`, `prism:coverDate`,
  `subtypeDescription`, `pubmed-id`, `citedby-count` — enough for discovery.
- Cursor pagination (`search-results.cursor.@next`) removes the 5,000-record ceiling.
- Document-type filter: `article` → `DOCTYPE(ar) OR PUBSTAGE(aip)`; `article,review`;
  `all`. Full code list: `ar, re, cp, ch, sh, le, ed, er, no, pr, ab, bk, bz, cr`.
- Weekly quotas: Author Search 5,000 (2 req/s) · Scopus Search 20,000 (9 req/s) ·
  Author Retrieval 5,000 (3 req/s). Quota headers: `X-RateLimit-*`; reset weekly.
- Twitter metrics were removed from PlumX-on-Scopus in Aug 2023 (see PlumX above).

---

## ORCID — Public API v3 (identity only)

```
GET https://pub.orcid.org/v3.0/{orcid}/works        Accept: application/vnd.orcid+json
```

- No key needed; 12 req/s, 40 burst; 25k reads/day per IP (100k with a registered client).
- Response: `group[].work-summary[]` with `put-code`, `title.title.value`, `type`,
  `publication-date.year.value`, `journal-title.value`,
  `external-ids.external-id[{type,value}]` (types include `doi`, `pmid`).
- Only **public** works are visible. Type filter (`journal-article`, `review`, …) is applied
  client-side because ORCID exposes no Scopus doctype.
- ORCID↔Scopus is not 1:1 (profiles split/merge) — see [03-methodology.md](03-methodology.md).

---

## What each source does *not* give you

| Gap | Consequence |
|---|---|
| PlumX: no mention URLs for many news items; no Twitter; aggregate-only Facebook | News mentions are outlet + headline + date + snippet; URLs may need later enrichment |
| Altmetric: Fetch tier not guaranteed free; Twitter stripped | Counts-only fallback is fully supported by the pipeline |
| Dimensions: no mention data | Metadata + score + citations only |
| Scopus/ORCID: no altmetrics | Discovery only |

---

Next: [03-methodology.md](03-methodology.md) · Ethics: [07-ethics-and-terms.md](07-ethics-and-terms.md)
