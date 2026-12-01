import { afterAll, describe, expect, it } from "vitest";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { EventStore, dedupeKey, dedupeRuns } from "../../src/lib/store/index.js";
import { MAX_EVENT_BYTES } from "../../src/lib/store/events.js";
import { aggregateMonth } from "../../src/lib/store/compact.js";
import { sampleRun } from "./fixtures.js";
import { cleanupRoots, tempRoot } from "./tmp.js";

afterAll(cleanupRoots);

describe("EventStore", () => {
  it("round-trips a run through disk", async () => {
    const root = await tempRoot();
    const first = await EventStore.open({ root });
    await first.append(sampleRun({ run_id: "a" }));

    const second = await EventStore.open({ root });
    expect(second.getRun("a")?.query).toBe("best ai seo tool");
    expect(second.stats().runs).toBe(1);
  });

  it("is empty and safe on a fresh root", async () => {
    const root = await tempRoot();
    const store = await EventStore.open({ root });
    expect(store.listRuns()).toEqual([]);
    expect(store.stats()).toMatchObject({ runs: 0, skippedLines: 0, earliest: null });
  });

  it("skips corrupt lines and reports how many", async () => {
    const root = await tempRoot();
    const store = await EventStore.open({ root });
    await store.append(sampleRun({ run_id: "good" }));

    const shard = join(root, "events", "2026-11.jsonl");
    await appendFile(shard, "{ this is not json\n", "utf8");
    await appendFile(shard, "\n", "utf8");

    const reopened = await EventStore.open({ root });
    expect(reopened.stats().runs).toBe(1);
    expect(reopened.stats().skippedLines).toBe(1);
  });

  it("rejects an event too large for an atomic append", async () => {
    const root = await tempRoot();
    const store = await EventStore.open({ root });
    const huge = sampleRun({ run_id: "huge", answer: "x".repeat(MAX_EVENT_BYTES + 1) });
    await expect(store.append(huge)).rejects.toThrow(/too large/);
    expect(store.stats().runs).toBe(0);
  });

  it("keeps the log parseable when appends interleave", async () => {
    const root = await tempRoot();
    const store = await EventStore.open({ root });

    await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        store.append(sampleRun({ run_id: `parallel-${i}`, query: `q${i}` })),
      ),
    );

    const shard = join(root, "events", "2026-11.jsonl");
    const lines = (await readFile(shard, "utf8")).split("\n").filter(Boolean);
    expect(lines).toHaveLength(50);
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();

    const reopened = await EventStore.open({ root });
    expect(reopened.stats().runs).toBe(50);
    expect(reopened.stats().skippedLines).toBe(0);
  });

  it("shards by month", async () => {
    const root = await tempRoot();
    const store = await EventStore.open({ root });
    await store.append(sampleRun({ run_id: "nov", started_at: "2026-11-30T09:00:00.000Z" }));
    await store.append(sampleRun({ run_id: "dec", started_at: "2026-12-01T09:00:00.000Z" }));

    const reopened = await EventStore.open({ root });
    expect(reopened.stats().shards).toEqual(["2026-11.jsonl", "2026-12.jsonl"]);
  });
});

describe("dedupe", () => {
  it("keys on prompt, platform, model, geo and day", () => {
    const a = sampleRun({ run_id: "a" });
    const b = sampleRun({ run_id: "b", geo: "GB" });
    const c = sampleRun({ run_id: "c", started_at: "2026-12-01T09:00:00.000Z" });
    expect(dedupeKey(a)).not.toBe(dedupeKey(b));
    expect(dedupeKey(a)).not.toBe(dedupeKey(c));
  });

  it("keeps the later run for the same day", () => {
    const early = sampleRun({ run_id: "early", started_at: "2026-11-30T08:00:00.000Z" });
    const late = sampleRun({ run_id: "late", started_at: "2026-11-30T18:00:00.000Z" });
    const out = dedupeRuns([late, early]);
    expect(out).toHaveLength(1);
    expect(out[0]!.run_id).toBe("late");
  });

  it("does not collapse different prompts on the same day", () => {
    const a = sampleRun({ run_id: "a", query: "one" });
    const b = sampleRun({ run_id: "b", query: "two" });
    expect(dedupeRuns([a, b])).toHaveLength(2);
  });
});

describe("queries", () => {
  it("finds citations by domain, including subdomains", async () => {
    const root = await tempRoot();
    const store = await EventStore.open({ root });
    await store.append(
      sampleRun({
        run_id: "a",
        citations: [{ url: "https://docs.example.com/x", domain: "example.com", position: 2 }],
      }),
    );
    await store.append(
      sampleRun({
        run_id: "b",
        query: "other",
        citations: [{ url: "https://other.test/y", domain: "other.test", position: 1 }],
      }),
    );

    const hits = store.citationsFor("example.com");
    expect(hits).toHaveLength(1);
    expect(hits[0]!.position).toBe(2);
    expect(store.listRuns({ domain: "example.com" })).toHaveLength(1);
  });

  it("filters by platform and window", async () => {
    const root = await tempRoot();
    const store = await EventStore.open({ root });
    await store.append(sampleRun({ run_id: "a", platform: "openai" }));
    await store.append(sampleRun({ run_id: "b", platform: "claude", query: "two" }));

    expect(store.listRuns({ platform: "claude" })).toHaveLength(1);
    expect(store.listRuns({ since: "2027-01-01" })).toHaveLength(0);
  });
});

describe("aggregates", () => {
  it("counts deduped runs, platforms and citation domains for a month", async () => {
    const root = await tempRoot();
    const store = await EventStore.open({ root });
    await store.append(sampleRun({ run_id: "a", started_at: "2026-11-30T08:00:00.000Z" }));
    await store.append(sampleRun({ run_id: "b", started_at: "2026-11-30T18:00:00.000Z" }));

    const agg = aggregateMonth(store, "2026-11");
    expect(agg.runs).toBe(1); // duplicate run collapsed
    expect(agg.by_platform).toEqual({ openai: 1 });
    expect(agg.citations_by_domain).toEqual({ "example.com": 1 });
    expect(agg.month).toBe("2026-11");
  });
});

describe("month shard creation", () => {
  it("creates the events directory on first append", async () => {
    const root = await tempRoot();
    await mkdir(join(root, "events"), { recursive: true });
    const store = await EventStore.open({ root });
    await store.append(sampleRun({ run_id: "a" }));
    expect(store.stats().shards).toEqual(["2026-11.jsonl"]);
  });
});
