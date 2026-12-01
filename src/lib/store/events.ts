import { createHash, randomBytes } from "node:crypto";
import type {
  CaptureMethod,
  CitationRecord,
  MeasurementSurface,
  Platform,
  RunStatus,
  SearchQuery,
  SourceSeen,
  Usage,
} from "../../types.js";

/** Bump when the on-disk event shape changes in a backward-incompatible way. */
export const EVENT_SCHEMA_VERSION = 1;

/**
 * Hard cap on a single serialised event.
 *
 * Appends rely on `O_APPEND` atomicity, which only holds for writes below the
 * platform's atomic-append size. Oversized events are rejected rather than
 * risking an interleaved line. See ADR-001.
 */
export const MAX_EVENT_BYTES = 64 * 1024;

export type RunOrigin = "live" | "cache_migration" | "snapshot_migration";

export type RunEvent = {
  type: "run";
  /** Event schema version, so old lines stay readable. */
  v: number;
  /** Time-ordered event id. */
  id: string;
  /** ISO-8601 timestamp the event was appended. */
  at: string;

  run_id: string;
  panel_id: string | null;
  prompt_id: string | null;
  /** The prompt or query text this run answers. Denormalised on purpose. */
  query: string;

  platform: Platform;
  surface: MeasurementSurface;
  capture_method: CaptureMethod;
  adapter_version: string;

  /** The model we requested. */
  model_id: string | null;
  /** The model the API actually reported. Null when the platform does not echo one. */
  model_version: string | null;

  geo: string | null;
  language: string | null;

  started_at: string;
  status: RunStatus;
  stop_reason: string | null;
  cost_usd: number | null;

  /** sha256 of the canonicalised response body. Same body => same hash. */
  evidence_hash: string;

  queries: SearchQuery[];
  sources_seen: SourceSeen[];
  citations: CitationRecord[];

  answer: string | null;
  answer_hash: string | null;

  usage: Usage | null;
  warnings: string[];

  origin: RunOrigin;
};

export type StoreEvent = RunEvent;

/**
 * RFC 9562 UUIDv7: 48-bit Unix-ms prefix, so ids sort by creation time.
 * Written by hand because Node's `randomUUID` only emits v4.
 */
export function uuidv7(now: number = Date.now()): string {
  const ts = BigInt(Math.max(0, Math.floor(now)));
  const bytes = randomBytes(16);

  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);

  bytes[6] = (bytes[6]! & 0x0f) | 0x70; // version 7
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // variant 10xx

  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Deterministic JSON: object keys sorted at every level, no whitespace.
 * Two structurally identical responses produce the same string, and therefore
 * the same `evidence_hash`.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortValue((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function evidenceHashOf(body: unknown): string {
  return sha256Hex(canonicalJson(body));
}

/** UTC month shard, e.g. `2026-11`. Invalid timestamps fall back to now. */
export function monthShard(at: string): string {
  const d = new Date(at);
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  return safe.toISOString().slice(0, 7);
}

export function serializeEvent(event: StoreEvent): string {
  return JSON.stringify(event);
}

/**
 * Parse one JSONL line. Returns null for anything that is not a well-formed
 * run event, so a single corrupt line cannot poison the whole history.
 */
export function parseEvent(line: string): StoreEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!raw || typeof raw !== "object") return null;
  const e = raw as Partial<StoreEvent>;

  if (e.type !== "run") return null;
  if (typeof e.run_id !== "string" || !e.run_id) return null;
  if (typeof e.started_at !== "string" || !e.started_at) return null;
  if (typeof e.platform !== "string") return null;
  if (!Array.isArray(e.citations)) return null;

  return e as StoreEvent;
}
