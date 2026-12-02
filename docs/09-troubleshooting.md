# 09 — Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `error: state directory is locked by pid …` | another harvest process is running (`.lock`) | wait for it, or delete `data/state/.lock` if stale |
| `error: no authors in state — run 'harvest manifest' first` | state empty | run `manifest` (or `init --manifest`) |
| `error: no works in state — run 'harvest works' first` | discovery not run | run `works` |
| `error: ALTMETRIC_KEY not configured` / `DIMENSIONS_KEY not configured` | key missing | add to `config.env` |
| `Scopus rejected credentials (HTTP 401/403)` | bad key, missing insttoken off-campus, or no entitlement | check `ELS_API_KEY`/`ELS_INST_TOKEN`; ask library/Elsevier API support to verify entitlements |
| `Scopus quota exceeded (429)` | weekly quota used up | quota resets 7 days after first use; add more keys or wait |
| Everything PlumX reports `not_found` | entitlement fine but DOIs not indexed, **or** the DOI isn't sent raw | DOIs must go raw in the path (slashes preserved); check with `verify --provider plumx` |
| A 404 that should have data | PlumX body-level 404 vs transport error are distinguished — check the raw payload under `data/raw/plumx/…` | compare `coverage_tier` in `provider_records.jsonl` |
| Mentions count is 0 but the work shows `mention` tier on plu.mx | jobs are fresh (`REFRESH_DAYS`) so the work was skipped | re-run with `--force` |
| Duplicate mentions after re-runs | would indicate a broken dedupe key — should not happen | `provider_mention_id` is the dedupe key; check for it in `mentions.jsonl` |
| Excel shows garbled characters (é, é) | CSV opened without BOM | CSVs are written with a UTF-8 BOM by default; re-export or open via Data → Import |
| Excel refuses the file / "repair" prompt | row limit (1,048,576) or cell limit (32,767) exceeded | split the sheet / snippets are truncated at export (Phase 7 handles this) |
| Requests feel slow | that's the politeness layer (≥1.2–2.5s between starts, rest every 30) | intentional; tune `*_DELAY_MS` down only if you accept the ToS risk |
| `taking over stale lock` warning | a previous run crashed >6h ago | informational; the lock was replaced |
| vitest hangs ~20s then fails | (dev) a fake fetch route didn't match → `NoRouteMatched` is surfaced without retries | fix the route's URL (remember the `/api/v1` prefix) |

## Diagnosing a work

```bash
npm run harvest -- status                                   # state overview
python3 - <<'PY'
import json, glob
for f in glob.glob("data/raw/plumx/*/artifact-*.json"):
    j = json.load(open(f))
    print(j["request"]["url"], "→", j["status"])
PY
```

Every number in the state is traceable to an archived payload — check `raw_path` on the
`provider_records.jsonl` row for the work in question.

---

Back to [index.md](index.md)
