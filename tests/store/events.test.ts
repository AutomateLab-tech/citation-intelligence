import { describe, it, expect } from "vitest";
import {
  canonicalJson,
  evidenceHashOf,
  monthShard,
  parseEvent,
  sha256Hex,
  uuidv7,
} from "../../src/lib/store/events.js";
import { sampleRun } from "./fixtures.js";

describe("canonicalJson", () => {
  it("sorts keys at every level", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it("preserves array order", () => {
    expect(canonicalJson([{ b: 1, a: 2 }])).toBe('[{"a":2,"b":1}]');
  });

  it("produces the same hash for structurally identical bodies", () => {
    const a = { z: 1, nested: { y: 2, x: 3 } };
    const b = { nested: { x: 3, y: 2 }, z: 1 };
    expect(evidenceHashOf(a)).toBe(evidenceHashOf(b));
  });

  it("changes the hash when content changes", () => {
    expect(evidenceHashOf({ a: 1 })).not.toBe(evidenceHashOf({ a: 2 }));
  });
});

describe("uuidv7", () => {
  it("sets the version and variant bits", () => {
    const id = uuidv7(1_800_000_000_000);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("encodes the timestamp in the first 48 bits and sorts by time", () => {
    const early = uuidv7(1_700_000_000_000);
    const late = uuidv7(1_800_000_000_000);
    expect(early < late).toBe(true);
    const hex = early.replace(/-/g, "").slice(0, 12);
    expect(parseInt(hex, 16)).toBe(1_700_000_000_000);
  });
});

describe("monthShard", () => {
  it("uses the UTC month", () => {
    expect(monthShard("2026-11-30T23:59:59.000Z")).toBe("2026-11");
    expect(monthShard("2026-01-01T00:00:00.000Z")).toBe("2026-01");
  });

  it("falls back to the current month for an unparseable timestamp", () => {
    expect(monthShard("not a date")).toBe(new Date().toISOString().slice(0, 7));
  });
});

describe("parseEvent", () => {
  it("round-trips a valid run", () => {
    const run = sampleRun();
    expect(parseEvent(JSON.stringify(run))?.run_id).toBe("run-1");
  });

  it("rejects malformed input without throwing", () => {
    expect(parseEvent("")).toBeNull();
    expect(parseEvent("{not json")).toBeNull();
    expect(parseEvent("null")).toBeNull();
    expect(parseEvent('{"type":"run"}')).toBeNull();
    expect(parseEvent('{"type":"run","run_id":"x","started_at":"now","platform":"openai"}')).toBeNull();
  });

  it("rejects unknown event types", () => {
    const run = { ...sampleRun(), type: "something_else" };
    expect(parseEvent(JSON.stringify(run))).toBeNull();
  });
});
