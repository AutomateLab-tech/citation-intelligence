# Changelog

## [0.13.0] — unreleased

The release that makes the numbers defensible. No tool is silently renamed;
two are deprecated with named replacements and stay functional until v1.0.0.

### Added

- **Append-only event store** (`events/YYYY-MM.jsonl`) with idempotent migration
  of v0.12 `cache.json`, `panels/` and `snapshots/`. ADR-001 records why a log
  rather than a database.
- **Adapter contract v2**: every run now records the queries the engine issued,
  every URL it read (`sources_seen`), every URL it cited with spans where the
  API provides them, the model the API echoed back, and an `evidence_hash`.
- **New tools**
  - `official_import`, `official_query` — Bing AI Performance and GSC
    Generative AI CSV imports (`data_class: "reported"`).
  - `coverage_matrix` — per-platform capability matrix and layer status.
  - `retrieval_eligibility`, `sources_seen` — read-vs-cited analysis where the
    API exposes a retrieval set.
  - `referrals_import` — GA4/Matomo/CSV referral analytics (L4).
  - `crawler_ingest` — nginx/Apache/Cloudflare log ingest with IP verification
    against published ranges (L5).
  - `metrics_query` — one read API with `data_class`, `method`, `sample_size`,
    `caveats`; refuses cross-class and blended metrics; `group_by` grouping.
  - `prompts_generate` — source-attributed prompt candidates.
  - `report_ai_visibility` — four measured layers, L3 explicitly not configured.
  - `export_dataset` — JSONL/CSV for the six core tables.
  - `cost_estimate` — projected USD from published unit prices with source URLs
    and a freshness date.
- **Statistical guards** (`src/lib/stats.ts`): Wilson intervals on every rate,
  `n = 1` rendered as a single observation, no trend line below `n = 30`.
- **Output schemas** now declare `sample_size`, `share_of_voice_sample` and the
  crawler simulated/observed evidence blocks, so the structured channel keeps
  the denominators the prose already had.
- **Single source of truth for the tool surface**: `TOOL_NAMES`,
  `TOOL_OUTPUT_SCHEMAS` and the `TOOLS` table are total records over the same
  union; `npm run check:registry` fails on any drift.

### Changed

- `metrics_query.group_by` is no longer ignored: it emits one envelope per group
  and refuses dimensions the metric's data does not carry.
- `audit_crawler_access` separates simulated probes from log-observed hits and
  never sums them.
- `referrals_import` keeps unattributed traffic in its own bucket instead of
  folding it into `direct`.
- Brave's platform identifier is `brave_serp` everywhere (was `brave` in the
  measurement taxonomy).

### Deprecated

- `report_visibility` → `report_ai_visibility` (the old report blended data
  classes into a single score).
- `official_query` → `metrics_query` (same reported store, same envelope, plus
  grouping).

Both are prefixed `DEPRECATED — use <replacement>` in their descriptions and are
scheduled for removal in v1.0.0.

### Removed

- `bing_serp` engine and adapter: the Bing Web Search API was retired on
  2025-08-11 and the adapter had been throwing.
- `brave` as a duplicate engine alias of `brave_serp`.

### Fixed

- SerpApi query parameters are redacted from diagnostics and errors, so a
  `SERPAPI_KEY` supplied in the query string does not leak into logs.

## 0.12.1 - 2026-10-12

- An incomplete visibility report now returns the provider error instead of a
  zero-citation result; a failed panel is no longer persisted as zero visibility.
  Five focused tests cover missing credentials, a provider failure, a valid
  zero-citation answer, a fully failed panel and selection of a successful
  engine. See [docs/release-notes-2026-10.md](docs/release-notes-2026-10.md).

## 0.12.0 - 2026-06-08

**Breaking:** MCP wire names no longer use dots. Anthropic's Messages API (and MCP clients that forward tool definitions to it — Claude Desktop, Claude Code, Zed, etc.) reject tool names outside `^[a-zA-Z0-9_-]{1,64}$`. Dotted names loaded the server but failed on first tool invocation with HTTP 400.

All 26 tools and 5 prompts renamed: namespace separator is now `_` instead of `.`. Semantics unchanged.

| Before (≤0.11.0) | After (≥0.12.0) |
|---|---|
| `citations.check` | `citations_check` |
| `citations.predict` | `citations_predict` |
| `citations.trend` | `citations_trend` |
| `citations.provenance` | `citations_provenance` |
| `citations.evidence` | `citations_evidence` |
| `citations.freshness` | `citations_freshness` |
| `domain.am_i_cited` | `domain_am_i_cited` |
| `domain.cited_for` | `domain_cited_for` |
| `domain.cited_for_diff` | `domain_cited_for_diff` |
| `panel.track` | `panel_track` |
| `panel.run` | `panel_run` |
| `report.visibility` | `report_visibility` |
| `competitors.compare` | `competitors_compare` |
| `competitors.compete` | `competitors_compete` |
| `competitors.canonical_set` | `competitors_canonical_set` |
| `signals.ai_overview` | `signals_ai_overview` |
| `signals.answer_box` | `signals_answer_box` |
| `signals.wikipedia` | `signals_wikipedia` |
| `signals.gsc_gap` | `signals_gsc_gap` |
| `signals.bing_gap` | `signals_bing_gap` |
| `audit.sitemap` | `audit_sitemap` |
| `audit.sitemap_map` | `audit_sitemap_map` |
| `audit.crawler_access` | `audit_crawler_access` |
| `audit.schema` | `audit_schema` |
| `audit.llms_txt` | `audit_llms_txt` |
| `audit.structured_data` | `audit_structured_data` |
| `audit.citation_readiness` (prompt) | `audit_citation_readiness` |
| `audit.competitor_snapshot` (prompt) | `audit_competitor_snapshot` |
| `audit.crawler_checkup` (prompt) | `audit_crawler_checkup` |
| `audit.gap_analysis` (prompt) | `audit_gap_analysis` |
| `audit.sitemap_coverage` (prompt) | `audit_sitemap_coverage` |

Fixes [#1](https://github.com/AutomateLab-tech/citation-intelligence/issues/1).

## 0.9.2 - 2026-05-26

Two adapter regressions blocking real queries:
- OpenAI adapter sent `system` as a top-level Responses-API parameter; the API renamed it to `instructions`, so every call returned `400 Unknown parameter: 'system'`. Switched to `instructions`. Affects `check_citations` (engine=auto when only `OPENAI_API_KEY` is set, or engine=openai explicitly), `canonical_competitor_set`, and any downstream tool that fans through OpenAI.
- `check_citations` output schema required `raw_answer: string | null`, but the `brave_serp` and `bing_serp` adapters (web_rank engines) legitimately omit `raw_answer` because SERP responses have no synthesized answer text. Calls succeeded upstream and citations landed in the local cache, but the tool returned `MCP error -32602: Invalid structured content ... raw_answer Required`. Schema is now `string | null | undefined`, with the description updated to call out that web_rank engines don't produce a raw answer.

## 0.6.0 - 2026-05-21

Four new tools, a seventh engine, plus MCP prompts and resources surfaces.

New tools:
- `citation_evidence(query, engine?, max_results?, context_chars?)` - extract the cited snippet from each citation's location in `raw_answer`. Returns context window + nearest quoted span or containing sentence per citation. Tells you *why* an engine cited a URL, not just *that* it did.
- `crawler_access_audit(url, bots?, fetch_with_ua?)` - verify GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-Web, PerplexityBot, Perplexity-User, CCBot, Google-Extended, Applebot-Extended, Bytespider, and Meta-ExternalAgent can fetch a URL. Parses robots.txt and does a live GET under each bot's User-Agent. Surfaces both robots.txt blocks and UA-based gating.
- `sitemap_citation_map(sitemap_url, domain?, since?, limit?)` - cross-reference a sitemap with the citation cache. Inverse of `audit_sitemap`: reports which URLs have actually been cited, by which engines and queries, vs which are unmapped. Requires the cache to be primed first.
- `canonical_competitor_set(query, engines?, top_n?, max_results?, exclude_domains?)` - fan a query across engines and aggregate citations by registered domain. Returns top competitor domains ranked by cross-engine consensus, with per-engine breakdown.

New engine:
- `google_ai_mode` adapter via SerpAPI's `google_ai_mode` endpoint (distinct from `ai_overview`). Wired into `check_citations` and downstream tools.

MCP surfaces beyond tools (Stage 3 / AL-566):
- **Prompts** - 5 server-side prompt templates the client can offer end users:
  - `audit_citation_readiness(url)` - chains predict_citation + schema_audit
  - `competitor_snapshot(query, your_url?)` - chains canonical_competitor_set + compete_for_query
  - `ai_crawler_checkup(url)` - runs crawler_access_audit and writes a remediation list
  - `citation_gap_analysis(domain, days?)` - drives gsc_citation_gap and suggests next editorial moves
  - `sitemap_coverage_review(sitemap_url)` - runs sitemap_citation_map and recommends priorities
- **Resources** - cache views clients can read without firing tools:
  - `citation://cache/summary` - entry counts by type/engine, unique queries/URLs, oldest/newest
  - `citation://panels` - saved panels + per-panel snapshot counts
  - `citation://docs/llms-txt` - llms.txt primer (markdown)
  - `citation://docs/ai-crawlers` - AI crawlers cheatsheet (markdown)
  - `citation://domain/{domain}/cited-for` - dynamic resource template: citations for `{domain}` from the local cache

Compatibility:
- `Engine` type now includes `google_ai_mode`. All tools that previously took an `engine` enum accept it; the downstream tools (`am_i_cited`, `run_panel`) extend their enum to match.
- New dep: `robots-parser@3.0.1` for `crawler_access_audit`.

## 0.5.1 - 2026-05-21

- Switch OpenAI adapter default model to `gpt-4o-mini` (was `gpt-4.1-mini`). Removed the `OPENAI_MODEL` env override - the model is now hardcoded. Citations come from the `web_search_preview` tool, not model reasoning, so the smaller model has no impact on citation quality.

## 0.5.0 - 2026-05-21

Four new tools, a sixth search engine, and a per-host fetch gate.

New tools:
- `schema_audit(url)` - deep schema.org validation. Walks every JSON-LD block, checks required fields per `@type` (Article needs `headline`+`author`+`datePublished`, FAQPage needs `mainEntity`, HowTo needs `step`, etc.), and reports malformed JSON-LD. Returns issues list and valid/invalid verdict.
- `llms_txt_generator(sitemap_url, site_title, ...)` - generate an `llms.txt` (https://llmstxt.org spec) from a sitemap. Groups URLs by top-level path; optional `fetch_titles=true` pulls `<title>` for richer link text.
- `answer_box_position(query, engine?, max_results?)` - bin each cited URL's first mention in `raw_answer` into early/middle/late thirds. Surfaces whether your URL is cited up-front or buried.
- `citation_provenance(query, engines?, max_results?)` - fan a query out across multiple engines and report per-URL cross-engine consensus. Returns `consensus_urls` (URLs cited by ALL engines) and `engine_count` per URL.

New engine:
- `brave` adapter via Brave Web Search API (`BRAVE_API_KEY`; free tier 2000/month). `engine` enum on `check_citations` extended.

Infrastructure:
- Per-host concurrency + rate-limit middleware in `lib/fetch.ts`. Env: `CITATION_MAX_CONCURRENT_PER_HOST` (default 4), `CITATION_MIN_INTERVAL_MS_PER_HOST` (default 0). 429 responses logged.
- `OPENAI_MODEL` env var lets callers override the default `gpt-4.1-mini` model on the OpenAI adapter (citations come from the `web_search_preview` tool, so cheaper models cost less without losing citation quality).

## 0.4.0 - 2026-05-21

Three new tools + observability + test coverage.

New tools:
- `compete_for_query(query, your_url, engine?, max_competitors?)` - end-to-end competitive snapshot. Calls `check_citations` to find what an AI cites, then runs `compare_domains` on your URL vs the top cited competitors. Returns your score, average competitor score, and the gap.
- `citation_freshness_score(query, engine?, max_results?)` - scores how recent the pages cited for a query are. 0-100 recency_score with 365-day halflife, plus per-URL freshness bucket (fresh/current/stale/ancient/unknown). Surfaces queries where AI cites old content.
- `cited_for_diff(domain, baseline_until, current_since?, engine?)` - diff of `cited_for` between two time windows. Returns queries gained and lost. Cache-only, no API spend.

Observability:
- New `CITATION_LOG_LEVEL` env var (`debug` / `info` / `warn` / `error`, default `info`) controls stderr verbosity.
- Centralized `lib/log.ts` stderr logger; all tool logging routes through it.
- Startup line now includes resolved log level and full tool list.

Coverage:
- Smoke tests extended to all v0.2.0 tools (track_queries, run_panel, citation_trend, compare_domains, wikipedia_mentions, audit_sitemap) and the three new v0.4.0 tools.
- Log-level resolution covered by tests.

Internal: server `version` constant in `src/index.ts` was stale at `0.1.0`; now tracks `package.json`.

## 0.3.0 - 2026-05-21

Page-level scoring rewrite. `predict_citation` now discriminates between thin pages and deep articles on the same domain.

New signals on `predict_citation`:
- Content depth: `word_count`, `reading_time_minutes`, `h1_count`, `h2_count`, `h2_question_count`, `table_of_contents_present`, `image_count`
- Structured data (split out): `has_article_schema`, `has_faq_schema`, `has_howto_schema`, `has_breadcrumb_schema`
- Link graph: `internal_link_count`, `external_link_count`, `authority_link_count` (counts links to wikipedia, github, .gov, .edu, arxiv, MDN, etc.)
- Metadata hygiene: `title_length`, `meta_description_length`, `has_open_graph`, `has_twitter_card`
- Freshness: `date_modified_iso`, `last_modified_days_ago` (parsed from JSON-LD `dateModified`, `article:modified_time`, or `<time datetime>`)

`scoreSignals` rebalanced across six buckets: domain authority (25), structured data (20), content depth (20), link graph (12), freshness (8), metadata hygiene (10), transport (5).

`suggestFixes` adds actionable advice for thin content, missing FAQ schema when question H2s exist, stale freshness, missing authority links, missing TOC on long pages.

## 0.2.0 - 2026-05-21

7 new tools for editorial workflows + bulk audits.

- `track_queries(name, queries[], domain?, action)` - save / load / list named query panels
- `run_panel(name, domain?, engine?)` - run a panel through am_i_cited and snapshot to disk
- `citation_trend(panel, since?)` - time-series report of citation rate + per-query gained/lost deltas
- `compare_domains(urls[])` - side-by-side predict_citation across 2-10 URLs
- `wikipedia_mentions(domain, limit?, lang?)` - list Wikipedia articles referencing the domain
- `audit_sitemap(sitemap_url, limit?, concurrency?)` - bulk predict_citation across every URL in a sitemap
- `gsc_citation_gap(domain, queries[], start_date, end_date, ...)` - join GSC performance with AI citation status to surface "ranks in Google but invisible in AI" queries

Adds `google-auth-library` dependency for service-account auth in `gsc_citation_gap`.

## 0.1.0 - 2026-05-21

Initial release.

- `check_citations(query, engine?, max_results?)` - URLs cited by Perplexity, Claude, ChatGPT, Gemini, or Bing
- `am_i_cited(domain, queries[], engine?)` - presence and rank for a domain across a query cluster
- `ai_overview(query, location?, hl?)` - Google AI Overview presence and cited sources (SerpAPI)
- `cited_for(domain, since?, engine?, limit?)` - queries the domain was cited for, from local cache
- `predict_citation(url)` - 0-100 citation likelihood from public signals (Wikipedia, schema.org, llms.txt, GitHub, Reddit, canonical, HTTPS)
- Local JSON cache at `~/.config/citation-intelligence/cache.json`
- BYO API key passthrough; nothing stored remotely
