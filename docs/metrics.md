# Metrics

`metrics_query` is the single read API for stored measurements. Every envelope
it returns carries `data_class`, `platform`, `surface`, `window`, `sample_size`,
`method` and `caveats`. There is no metric that omits its denominator.

## Observed metrics (L2 / L4)

### `citation_rate`

- Definition: clean runs that cite the domain ÷ clean runs measured.
- Denominator: `sample_size` = clean runs (`status: "ok"`) in the window.
- Example: 9 runs, 6 cite `automatelab.tech` → 0.667, `sample_size: 9`, Wilson
  interval attached. With `sample_size: 1` the result is `kind:
  "single_observation"` with the 1/0 value and no rate field.

### `share_of_citations`

- Definition: the domain's citations ÷ all citations in the same run set, with
  each URL counted once per run.
- Denominator: total distinct citations in those runs.
- Use it for competitor share, not for "visibility".

### `citation_position`

- Definition: median first-citation position of the domain across runs that cite it.
- Denominator: runs that cited the domain. Returns `null` when none did.

### `engine_coverage`

- Definition: platforms that cited the domain at least once ÷ platforms measured.
- Denominator: distinct platforms with at least one clean run.
- Missing is not zero: a platform that was never measured is excluded from the
  denominator, not counted as a non-citation.

### `query_capture_rate`

- Definition: responses whose recorded engine queries mention `term` ÷ responses
  with recorded queries.
- Denominator: runs with a non-empty `queries[]`. Engines that do not attribute
  queries contribute nothing to either side.

### `retrieval_eligibility`

- Definition: read-but-not-cited URLs ÷ URLs read.
- Denominator: `read_count`, the URLs in the response's consulted-sources set.
- Only OpenAI, Claude and Gemini expose a read set. Other platforms return an
  explicit "not supported" reason and are never approximated from a different API.

### `ai_referral_sessions`

- Definition: sessions from imported referral rows whose source classifies as an
  AI assistant.
- Denominator: imported rows. A session attributed by referrer; app traffic and
  dark referrals are excluded and reported as `unattributed`.

### `ai_referral_conversion_rate`

- Definition: conversions ÷ AI-referred sessions.
- Denominator: AI-referred sessions. `n = 1` is a single observation, not a rate.

## Reported metrics (L1)

### `ai_impressions`

- Definition: sum of imported GSC Generative AI report impressions.
- Denominator: imported rows. It is a platform count, not a sample: GSC exposes
  impressions only and no per-query or citation dimension. `official_query`
  refuses `citations` for `google_search` rather than returning zero.

### `official_citations`

- Definition: sum of imported Bing AI Performance citation counts.
- Denominator: imported rows. Bing's definition of a citation is Bing's; it is
  not comparable to `citation_rate` and never added to it.

## Refused names

`visibility_score`, `ai_visibility`, `blended_visibility` mix `observed` and
`reported` data. Asking for them returns an error naming the per-class
alternatives. This is deliberate: a blended score is not a quantity, and every
"AI visibility score" on the market that blends impressions with citation
counts is measuring an invented unit.

## Grouping

`group_by` emits one envelope per group. Observed metrics support `platform`
and `day`; reported metrics support `page`, `country`, `device`, `date`,
`grounding_query` and `topic`. A dimension the metric's data does not carry is
refused, never silently ignored. Referral metrics have no platform dimension
(analytics traffic is not per-engine), so `group_by: "platform"` is refused for
them with that explanation.

## Statistical guards

- Rates always carry a Wilson score interval (`src/lib/stats.ts`).
- `n = 1` renders as `single_observation`; there is no code path that turns it
  into a percentage.
- Trend lines require `n ≥ 30`. `30–49` is labelled `directional`; `≥ 50` is
  `stable`. Below 30, no trend is emitted.
