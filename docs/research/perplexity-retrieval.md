# Research Note: Perplexity Agent API Retrieval Set (D3 / CI-033)

- **Status:** pending live keyed verification
- **Decision (D3):** Until a live `POST https://api.perplexity.ai/v1/agent` response body is captured and verified to contain a distinct consulted-sources array separate from inline citations, `retrieval_eligibility` **must** return:
  ```json
  {
    "platform": "perplexity",
    "supported": false,
    "reason": "no retrieval set verified in Agent API response"
  }
  ```
- **Prohibition:** `sources_seen` must never be approximated from a separate `POST /search` call and presented as the Agent API's retrieval set.
