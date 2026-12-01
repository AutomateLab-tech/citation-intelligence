# Migrating from 0.12 to 0.13

v0.13 is additive for existing installs: every 0.12 tool name still resolves,
and legacy `cache.json`, `panels/` and `snapshots/` are read but never
rewritten. The changes below are the ones that can affect a caller.

## Engines

| 0.12 | 0.13 |
|---|---|
| `bing_serp` | **removed.** The Bing Web Search API was retired on 2025-08-11 and the adapter had been throwing. Use `official_import` with a Bing AI Performance CSV instead. |
| `brave` | **removed** as an alias. Use `brave_serp`. |
| platform `brave` in stored metrics | now `brave_serp` |

`citations_check engine=` no longer accepts `bing_serp`. Passing it returns a
validation error naming the supported engines.

## Tools

No tool was renamed. Two are deprecated and still work:

| Deprecated | Replacement | What changes |
|---|---|---|
| `report_visibility` | `report_ai_visibility` | The old report returned a blended visibility figure that mixed reported and observed data. The replacement returns four labelled layers and refuses to total across classes. If you need the old Markdown artifact, keep calling `report_visibility` until v1.0.0. |
| `official_query` | `metrics_query` | Same reported store and the same provenance envelope. `metrics_query` adds `group_by` and multi-metric calls. |

Both descriptions now start with `DEPRECATED — use <replacement>`. Removal is
v1.0.0, not this release.

## Output fields

- Rates now carry `sample_size` (the denominator) and, where a rate is present,
  a Wilson `interval`. A response with `sample_size: 1` is a
  `single_observation`, not a rate.
- `domain_am_i_cited` multi-engine rows carry per-engine `sample_size`.
- `audit_crawler_access` now returns `bots[].evidence: "simulated"` and an
  `evidence` block with `simulated` (probes) and `observed` (log hits). The two
  are never summed.
- `metrics_query.group_by` now emits one envelope per group instead of ignoring
  the parameter.
- `referrals_import` reports unattributed traffic separately; it is never merged
  into `direct`.

## Storage

New measurements are written to an append-only event log. Import your existing
data once (idempotent, safe to re-run):

```bash
npm run build && npm run migrate
```

The migration reads `cache.json`, `panels/` and `snapshots/` and appends events
for anything not already present. Legacy files are left untouched as a fallback.
See [docs/data-model.md](data-model.md) and
[docs/adr/001-event-log-storage.md](adr/001-event-log-storage.md).

## New tools you can adopt immediately

`official_import`, `official_query`, `coverage_matrix`, `retrieval_eligibility`,
`sources_seen`, `referrals_import`, `crawler_ingest`, `metrics_query`,
`prompts_generate`, `report_ai_visibility`, `export_dataset`, `cost_estimate`.
See [docs/tool-surface.md](tool-surface.md) for the full list.

## Reporting changes that may break a dashboard

- `metrics_query` refuses `visibility_score`, `ai_visibility` and
  `blended_visibility` by name. There is no replacement that returns a single
  blended number; query the per-class metrics ([docs/metrics.md](metrics.md)).
- `official_query` refuses `citations` for `google_search`: the GSC Generative
  AI report exposes impressions only.
