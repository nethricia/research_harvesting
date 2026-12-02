# Documentation

Research-oriented documentation for the **research_harvesting** project: a harvester for
article-level altmetrics (especially *mention evidence* — where research is picked up by
news, blogs, policy documents and other non-traditional channels) for a defined cohort of
authors.

## Map

| Doc | What it covers |
|---|---|
| [01-overview.md](01-overview.md) | What the project is, the research background (altmetrics, why PlumX is primary), pilot cohort, design principles |
| [02-data-sources.md](02-data-sources.md) | Every data source: what you get, access requirements, endpoints, quirks, limits — all verified against live responses |
| [03-methodology.md](03-methodology.md) | How works are discovered and matched (DOI → PMID → EID), normalisation rules, coverage tiers, dedupe, caveats for analysis |
| [04-architecture.md](04-architecture.md) | Pipeline stages, module map, JSONL state model, job checkpointing, the politeness/throttle layer |
| [05-data-dictionary.md](05-data-dictionary.md) | Column-by-column reference for every state and output file |
| [06-usage.md](06-usage.md) | Setup, configuration, CLI reference, full-run / resume / refresh workflows, testing |
| [07-ethics-and-terms.md](07-ethics-and-terms.md) | Terms of service notes for each source, permission status, data-minimisation and publication guidance |
| [08-extending.md](08-extending.md) | Adding a provider or output format, scale limits, future work |
| [09-troubleshooting.md](09-troubleshooting.md) | Common errors and how to fix them |
| [spec/build-spec.md](spec/build-spec.md) | The authoritative implementation spec (phases, acceptance criteria, risks) |

## Who this is for

- **Researchers** studying altmetrics / societal impact who want to replicate or extend the
  harvest (e.g. for a dissertation on how research circulates outside formal citations).
- **Contributors** who want to add a data source, an output format, or scale the cohort.

Start with [01-overview.md](01-overview.md), then [02-data-sources.md](02-data-sources.md)
if you care about the data, or [06-usage.md](06-usage.md) if you just want to run it.

---

Last updated: 2026-12-02
