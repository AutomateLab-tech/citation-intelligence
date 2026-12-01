# Data model

Everything this server measures is stored locally under
`$CITATION_CONFIG_DIR` (default `~/.config/citation-intelligence`). Nothing is
uploaded.

## Layout

```
<root>/
  events/YYYY-MM.jsonl        # append-only run log (source of truth)
  aggregates/YYYY-MM.json     # regenerable monthly roll-ups
  official/YYYY-MM.jsonl      # imported official (L1) rows
  referrals/YYYY-MM.jsonl     # imported referral rows (L4)
  crawler/YYYY-MM.jsonl       # imported crawler hits (L5)
  exports/<stamp>/            # export_dataset output
  cache.json                  # legacy v0.12 cache (read-only)
  panels/                     # legacy v0.12 panels (read-only)
  snapshots/                  # legacy v0.12 snapshots (read-only)
```

Why a log and not a database: see
[ADR-001](adr/001-event-log-storage.md). The log is the source of truth; the
index is rebuilt on open, and roll-ups can be deleted without data loss.

## Tables

### `runs` (`events/*.jsonl`)

One JSON object per line, one line per engine run. The exported `runs` table is
these lines verbatim, so a JSONL export can be appended to a fresh store and
replayed.

| Field | Meaning |
|---|---|
| `run_id` | UUID v7 for the attempt. |
| `evidence_hash` | SHA-256 of the canonicalised response body. Same body → same hash, different `run_id`. |
| `started_at` | UTC ISO-8601. |
| `platform` | `openai`, `claude`, `gemini`, `perplexity`, `google_ai_mode`, `google_ai_overview`, `brave_serp`, `google_search`, `bing`, `unknown`. |
| `surface` | `api`, `ui`, `serp_capture`, `webmaster_report`, `log`, `derived`. |
| `model_id` / `model_version` | The model requested and the model the API echoed back. The echoed value is what is stored. |
| `status` | `ok`, `partial`, `error`. Only `ok` runs contribute to rates. |
| `queries[]` | Queries the engine actually issued (`seq`, `query`, `origin`). |
| `sources_seen[]` | URLs the engine read (`url`, `domain`, `rank`, `access`). |
| `citations[]` | URLs the engine cited (`url`, `domain`, `position`, optional `span_start`/`span_end`/`cited_text`/`page_age`). |
| `usage` | `searches`, tokens, `cost_usd` when the provider reports it. |

Dedupe: a run is identified by prompt + platform + model + geo + day. The latest
complete run for that key wins; `dedupedRuns()` is what metric tools read.

### `queries`, `sources_seen`, `citations`

Flattened projections of the same event lines, one row per query / read URL /
citation, each carrying `run_id`, `platform` and `started_at`. They exist for
CSV consumers; nothing is added that is not in the run.

### `official_metrics`

One row per imported official datapoint: `platform`, `property`, `date`,
`metric`, `dimension`, `dimension_value`, `value`, `metric_available`,
`source_file`, `dedupe_key`. `metric_available: false` marks a metric the
platform does not officially supply.

### `referrals`

One row per imported analytics row: `date`, `source`, `medium`,
`source_class` (AI canonical name or `other`/`unattributed`), `ai_canonical`,
`sessions`, `engaged_sessions`, `conversions`, `source_system`, `source_file`.

### `crawler_hits`

One row per log line that matched (or failed to match) a crawler:
`date`, `bot`, `bot_family`, `bot_verified`, `ua`, `ip`, `method`, `path`,
`status`, `bytes`, `source_system`, `source_file`, `dedupe_source`.

## Idempotency

Every store dedupes on a natural key (`dedupe_key` / `evidence_hash`), so
re-importing the same CSV, log or panel twice writes zero new rows. Importers
report `rows_skipped_duplicate` and leave legacy files untouched.

## Export

`export_dataset` writes the six core tables (`runs`, `queries`, `sources_seen`,
`citations`, `official_metrics`, `referrals`) to JSONL or CSV, optionally
windowed by date. CSV flattens nested values into JSON strings — use JSONL when
provenance matters.
