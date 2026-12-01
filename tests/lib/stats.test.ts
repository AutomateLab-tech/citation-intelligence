import { describe, expect, it } from "vitest";
import {
  describeRate,
  median,
  trendEligible,
  trendLabel,
  wilsonInterval,
} from "../../src/lib/stats.js";

describe("CI-051 statistical guards", () => {
  it("n=10 of 10 returns an interval, never a bare 100%", () => {
    const rate = describeRate(10, 10);
    expect(rate.kind).toBe("rate");
    if (rate.kind !== "rate") return;
    expect(rate.value).toBe(1);
    expect(rate.interval.lower).toBeLessThan(1);
    expect(rate.interval.upper).toBe(1);
    expect(rate.trend_eligible).toBe(false); // n < 30: no trend line
    expect(rate.label).toBeNull();
  });

  it("n=1 renders as a single observation with no rate field", () => {
    const single = describeRate(1, 1);
    expect(single).toEqual({
      kind: "single_observation",
      value: 1,
      sample_size: 1,
      label: "single observation",
    });
    // Structural: the single-observation variant has no rate/interval keys.
    expect("rate" in single).toBe(false);
    expect("interval" in single).toBe(false);

    const zero = describeRate(0, 1);
    expect(zero.kind).toBe("single_observation");
    expect(zero.value).toBe(0);
  });

  it("Wilson interval is symmetric-ish around the point estimate and within [0,1]", () => {
    const { lower, upper } = wilsonInterval(50, 100);
    expect(lower).toBeGreaterThan(0.35);
    expect(upper).toBeLessThan(0.65);
    expect(lower).toBeLessThanOrEqual(0.5);
    expect(upper).toBeGreaterThanOrEqual(0.5);
  });

  it("rejects invalid inputs instead of producing nonsense", () => {
    expect(() => wilsonInterval(5, 0)).toThrow();
    expect(() => wilsonInterval(11, 10)).toThrow();
    expect(() => describeRate(1, 0)).toThrow();
  });

  it("trend guards: n<30 refused, 30–49 directional, ≥50 stable", () => {
    expect(trendEligible(29)).toBe(false);
    expect(trendEligible(30)).toBe(true);
    expect(trendLabel(29)).toBeNull();
    expect(trendLabel(35)).toBe("directional");
    expect(trendLabel(50)).toBe("stable");
  });

  it("median handles even and odd counts", () => {
    expect(median([1, 3, 5])).toBe(3);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});
