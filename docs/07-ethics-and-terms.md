# 07 — Ethics, terms of service, and good practice

This project queries commercial scholarly-metadata services. Everything here was checked
before building; re-check before publishing any derived dataset.

## Provider-by-provider

### PlumX (Elsevier / Plum Analytics)

- The **official PlumX Metrics API** (`api.elsevier.com/analytics/plumx/…`) is the intended
  programmatic route but returns **aggregate counts only** — no mention evidence — and
  requires an active Scopus entitlement on the key. Elsevier API keys do not enable data
  access by default; entitlements are verified per key.
- The **artifact details page** (`plu.mx/plum/a/?doi=…`) is backed by an internal JSON API
  (`plu.mx/api/v1/…`) which exposes the mention evidence. This project uses it because it
  is the only route to mention-level PlumX data.
- **Terms risk:** the PlumX *Widget* Terms of Use explicitly prohibit robots/spiders,
  excessive service calls, and "aggregating metadata or other Elsevier Content to create
  databases". robots.txt does not disallow `/api/v1/` or `/plum/a/` (it blocks `/search/`,
  `/export_*`, `/analytics/`, widget internals), but robots.txt compliance does not settle
  the contractual question.
- **Mitigations in this project:** written permission requested from Elsevier/PlumX
  (record the outcome here when it arrives); honest `User-Agent` with contact email;
  strictly serial requests with ≥1.2s delay + jitter; a long rest every 30 requests;
  adaptive slowdown on any pushback; local caching (`REFRESH_DAYS=7`); raw payload archive
  for traceability; **no redistribution of the raw mention dump** — the dissertation
  publishes aggregates and representative examples only.

### Altmetric (Digital Science)

- The Details Page API requires a key. The **SRAD** program (Scientometric Researcher
  Access to Data) grants free access for non-commercial scientometric research — Counts
  Only tier and, on review, Full Access (`fetch`). Access is **time-limited (max 6
  months)** and requires attribution.
- Usage restrictions: no bulk redistribution, no building a substitute dataset; attribution
  required wherever Altmetric data is displayed. Counts-only fallback is implemented and
  expected.
- When the SRAD key arrives: archive payloads locally (already done), keep the 6-month
  window in mind when scheduling the full harvest, and cite Altmetric in any output.

### Dimensions (Digital Science)

- Subscription-based; SRAD also covers it. The Analytics API explicitly states it is **not
  intended for bulk data or to power dashboards**; use is batched (50 DOIs) and throttled
  well below the 30 req/min IP limit.
- Same attribution/no-redistribution expectations as Altmetric.

### Scopus (Elsevier)

- API access requires an institutional subscription and an API key with verified
  entitlements; institutional tokens (`X-ELS-Insttoken`) are needed off-campus. Text and
  data mining rules apply to content beyond metadata; this project retrieves search-level
  metadata only (eid, doi, title, journal, date, type).
- Weekly quotas per key (Author Search 5k, Scopus Search 20k); `X-RateLimit-*` headers are
  tracked and logged.

### ORCID

- Public API terms: non-commercial use, respect rate limits (25k reads/day per IP), no
  continuous polling. Data are CC0/publisher-licensed per record; only public data is read.

## Data-minimisation principles used here

1. **Collect what the research question needs** — mention evidence and counts for the
   cohort's works; no user-level or social-media user data beyond what providers expose
   publicly (Altmetric strips Twitter content by design).
2. **Archive raw payloads locally, publish aggregates.** The dissertation reports counts,
   outlet distributions and representative examples — not the full mention dump.
3. **Every number is traceable** to an archived payload and a fetch timestamp.
4. **No re-identification**: outlets and institutional pages only.

## Practical checklist before publishing

- [ ] Written permission (PlumX) on file; SRAD terms re-read for the final version.
- [ ] Provider attribution strings included (Altmetric branding guidelines).
- [ ] Observation window (`fetched_at` range / PlumX `as_of`) reported in the methods.
- [ ] No bulk raw dumps in appendices or repositories; aggregates + examples only.
- [ ] Cohort definition (manifest) described; author consent not required for public
      bibliometric data, but institutional norms (e.g. ethics committee) respected.

## Honest limitations to state in any write-up

- PlumX coverage gaps for recent, non-English and non-DOI outputs.
- News mentions without direct links (outlet + headline + snippet only).
- No Twitter/X data anywhere in PlumX/Altmetric since 2023.
- Provider overlap (Dimensions carries the Altmetric score) — not independent signals.
- Counts are snapshots at harvest time, not stable historical facts.

---

See also: [02-data-sources.md](02-data-sources.md) · spec §15 (risk register)
