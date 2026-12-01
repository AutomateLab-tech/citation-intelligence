# Citation Intelligence maintenance guide

Use a fixed query set and record the engine and observation time. A missing citation in one response is not proof that a page is absent from an engine. Keep recorded responses separate from new observations.

## Installation and compatibility

Follow the repository README for the supported install method and runtime. Pin the version used in a reproducible example. Keep credentials in your client configuration, outside shared fixtures.

## Verified tool surface

The authoritative list is [the tool surface document](tool-surface.md), derived
from `src/tool-names.ts`. The compiled server advertises the same names, one
`outputSchema` per tool. `npm run check:registry` fails if the registry, the
registration table and the published schemas drift apart.

Two names are deprecated in v0.13 and still work until v1.0.0:
`report_visibility` (use `report_ai_visibility`) and `official_query` (use
`metrics_query`). Their descriptions carry the `DEPRECATED` prefix.

## First call

Start with `report_ai_visibility` for the layered view, or `metrics_query` for a
single metric with its `data_class`, `sample_size` and caveats. `citations_provenance`
remains the first call for a specific query.

## Verify a change

Record the package or snapshot version, exact input, observation time and actual output. Check a materially different input and a valid neighboring case. Treat expected output as a fixture, not a live measurement.

## Usage walkthrough

See [the tested usage walkthrough](usage-walkthrough.md) for a concrete input and verification steps.
