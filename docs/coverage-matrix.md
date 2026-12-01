# Platform Coverage Matrix

Single source of truth in code: `src/lib/coverage.ts` (`COVERAGE_MATRIX`).

| Platform | Official Answer API | Official Webmaster Report | Query Attribution | Cited URL + Ordering | Read-vs-Cited Split | Geo Targeting | Language Targeting | Domain Filter |
|---|---|---|---|---|---|---|---|---|
| **ChatGPT (OpenAI API)** | Supported | Unavailable | Supported | Supported | Supported | Supported | Partial | Supported |
| **Google Search (GSC Gen AI + AIO)** | Unavailable | Partial (impressions only, CSV) | Unavailable | Partial (SERP capture) | Unavailable | Partial | Partial | Unavailable |
| **Bing / Microsoft Copilot** | Unavailable | Supported (CSV only, no API) | Partial (grouped grounding phrases) | Partial | Unavailable | Partial | Partial | Unavailable |
| **Perplexity** | Supported | Unavailable | Unverified | Supported | Unverified | Supported | Supported | Supported |
| **Anthropic / Claude** | Supported | Unavailable | Supported | Supported | Supported | Supported | Partial | Supported |
| **Google Gemini API** | Supported | Unavailable | Supported | Supported | Supported | Unavailable | Partial | Unavailable |

## Layer Status Rules

- **L1 (Official platform data):** marked `"not configured"` until at least one Bing AI Performance or GSC Gen AI CSV has been imported for the property. Never reported as `"zero impressions"`.
- **L2 (Grounded API testing):** marked `"not configured"` until at least one `surface: "api"` run is recorded in the event store.
- **L3 (Consumer UI / SERP capture):** marked `"not configured"` until at least one `surface: "serp_capture"` or `"ui"` run is recorded.
