# ADR 001 — Event-log storage instead of a relational database

- **Status:** accepted
- **Date:** 2026-11-30
- **Deciders:** maintainers
- **Context ticket:** CI-001
- **Supersedes:** the `cache.json` + `panels/*.json` + `snapshots/*/*.json` layout of v0.12.x

## Context

v0.12 keeps three unrelated JSON surfaces under `~/.config/citation-intelligence/`:

| Surface | Shape | Problem |
|---|---|---|
| `cache.json` | one entry per `(query, engine)`, latest wins | no history, whole-file rewrite, no run identity |
| `panels/<name>.json` | panel definition | fine, but detached from observations |
| `snapshots/<panel>/<iso>.json` | one aggregate per run | the only history that exists, and it is lossy |

The product needs, in order: an immutable record of what was asked, what each
engine searched, what it read, what it cited, and which model answered. It also
needs to recompute metrics over the whole history when a definition changes.

That is an append-only event stream, not a set of mutable snapshots.

## Decision

Adopt an **append-only JSONL event log** as the source of truth.

- One file per month: `events/YYYY-MM.jsonl`, one JSON object per line.
- Every line is a complete, self-describing measurement (`run` events today; the
  same envelope carries `official_metric`, `referral`, `crawler_hit` events later).
- An in-memory index is rebuilt on open. It is a cache, not a store.
- Derived monthly aggregates are written to `aggregates/YYYY-MM.json`.
  Aggregates never replace source events.

### Why not SQLite

| Option | Rejected because |
|---|---|
| `better-sqlite3` | native build step breaks `npx` on platforms without prebuilds, in a package whose entire promise is zero infrastructure |
| `node:sqlite` | requires Node ≥ 22.5; `package.json` declares `>=20` |

The event volume here is ~18,000 events/month at full panel scale. A year of data
is a few hundred MB of line-delimited JSON and fits trivially in memory. A
relational engine buys nothing at this size and costs portability.

### Fallback trigger

If `metrics_query` p95 exceeds **400 ms** over a 12-month window, move the
*derived* layer to SQLite. The event log stays the source of truth, so the
migration is non-destructive and reversible.

## Consequences

**Positive**

- Full replay: any metric can be recomputed from history after a definition change.
- Idempotent migration: derived run IDs make legacy imports safe to re-run.
- Portable: no native dependency, no server, no migration DSL.
- The three data classes (`observed` / `reported` / `estimated`) become a property
  of the event, so they cannot be silently blended downstream.

**Negative**

- Compaction must be scheduled or triggered; the log grows monotonically.
- Each append is a single `write()` on an `O_APPEND` handle followed by `fsync`,
  so a crash cannot leave a partial line. Interleaving between *processes* is
  best-effort: the store assumes one writer (the MCP server) per config root.
  Events above 64 KiB are rejected rather than risking a split write.
- Query performance degrades linearly with history size. Accepted, with the
  trigger above.

## Compliance

- `src/lib/fetch.ts` is untouched by this ADR.
- Legacy files are never deleted or rewritten by the importer.
