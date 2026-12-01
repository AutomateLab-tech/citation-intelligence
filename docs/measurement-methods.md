# Measurement methods

What each layer measures, how it collects the data, and what it cannot tell you.
If a claim in the README is not backed by a row here, the README is wrong.

## Three data classes

Every number this server returns carries exactly one `data_class`. The classes
are never summed, averaged or blended.

| Class | Meaning | Example |
|---|---|---|
| `reported` | The platform counted it and told us the number. We did not observe anything. | Google Search Console Generative AI impressions; Bing AI Performance citations |
| `observed` | We made the request, stored the response, and counted from it. | `citation_rate` over stored panel runs; crawler requests in an access log |
| `estimated` | Inferred from observations, with the inference stated. | `cost_estimate` projections from published unit prices |

A request that asks for metrics from two classes is refused by name:
`metrics_query` returns the per-class alternatives instead of a total. Blended
names (`visibility_score`, `ai_visibility`, `blended_visibility`) are refused
outright — they are not quantities.

## Six collection surfaces

| Surface | What it means | What it does **not** mean |
|---|---|---|
| `api` | First-party answer API with grounded search (OpenAI, Anthropic, Gemini). | It is not the consumer product. Model routing, memory and personalisation differ. |
| `ui` | Consumer UI capture through a real product session. | Still not your session: no login, no personalisation, no A/B variant control. |
| `serp_capture` | Third-party capture of a consumer surface (Google AI Mode / AI Overview via SerpAPI). | Not a rank tracker, and not stable across locales and capture times. |
| `webmaster_report` | Platform-reported webmaster data imported from CSV (GSC, Bing AI Performance). | Not query-level ground truth: the platform decides what a citation or impression is. |
| `log` | Server or CDN access logs. | A fetch is not a read, and a user agent is not proof of identity. |
| `derived` | Computed from other observations. | It adds no new evidence; it only rearranges evidence already counted. |

No surface is described here as accurate to a consumer session. API proxies and
consumer products are different transports and can return different citations
for the same query. That is why every response carries an `interpretation_note`.

## Per-layer method

### L1 — official platform reports (`reported`)

- Input: CSV exports from Bing Webmaster Tools (AI Performance) and Google
  Search Console (Generative AI), imported with `official_import`.
- Method: sums and groupings of rows the platform supplied.
- Denominators: row counts, not measurement units. A reported total of
  impressions has no session or query denominator, because the platform does
  not publish one.
- Does not measure: who the users were, which queries produced the impression,
  or whether the answer text mentioned the brand. GSC's Generative AI report
  exposes impressions only — `official_query` refuses `citations` for it.

### L2 — grounded API testing (`observed`)

- Input: prompt-panel runs recorded in the append-only event log.
- Method: each clean run (`status: "ok"`) is one observation. `citation_rate` is
  cited runs ÷ clean runs; `share_of_citations` is the domain's citations ÷ all
  citations in the same run set; `retrieval_eligibility` compares the response's
  consulted-sources set with its cited set.
- Denominators: clean runs, or read URLs — always exposed as `sample_size`.
- Guards: `n = 1` is rendered as a single observation, never a rate. Rates carry
  a Wilson score interval. Trend lines require `n ≥ 30`; `30–49` is labelled
  "directional".
- Does not measure: consumer-product behaviour, or read sets for platforms that
  do not expose one (Perplexity, AI Mode, AI Overview, Brave SERP) — those
  return `supported: false` with a reason rather than an approximation.

### L3 — consumer UI capture (not part of the headline report)

- Status: available only through the separate `signals_ai_overview` capture.
- `report_ai_visibility` reports L3 as `not configured` by design. Including a
  UI scrape in an executive report invites exactly the overclaiming this
  server exists to avoid.

### L4 — referral analytics (`observed`)

- Input: GA4 Traffic acquisition CSV (or any `date,source,medium,sessions` CSV)
  imported with `referrals_import`.
- Method: rows whose source is a known AI host are classified as AI referrals;
  the rest are counted in `other`. Traffic with no referrer is reported as
  `unattributed` and never merged into a `direct` bucket.
- Denominators: imported rows, sessions, conversions.
- Does not measure: citations. A referral is a session attributed by referrer,
  which misses app traffic and dark referrals entirely.

### L5 — crawler intelligence (`observed`)

- Input: nginx/Apache combined logs or Cloudflare CSV exports, imported with
  `crawler_ingest`.
- Method: user-agent match against known AI crawlers, then an IP check against
  published range files. `bot_verified` is true only on an IP match inside a
  loaded range file; a missing range file leaves hits `ua_only`.
- Denominators: requests, distinct paths.
- Does not measure: page reads or inclusion in an answer. A log line is a fetch.

## Trust levels

- `verified` — IP inside a published range file.
- `user-agent match only` — the UA matched but the IP could not be verified, or
  no range file was loaded. Spoofable.
- `simulated` — a probe we sent ourselves (`audit_crawler_access`). Always
  reported separately from log observations and never summed with them.
