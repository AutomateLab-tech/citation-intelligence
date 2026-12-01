/**
 * Statistical guards shared by every metric-producing tool.
 *
 * Rules (from the metrics spec — these are API behaviour, not documentation):
 * 1. A rate always carries a Wilson score interval, never a bare percentage.
 * 2. `n = 1` renders as "single observation", never as a rate.
 * 3. No trend line below `n = 30`; `30–49` is labelled "directional".
 */

export const TREND_MIN_N = 30;
export const TREND_STABLE_N = 50;

/** Wilson score interval for a binomial proportion. */
export function wilsonInterval(
  successes: number,
  n: number,
  z = 1.96,
): { lower: number; upper: number } {
  if (n <= 0) throw new Error("wilsonInterval: n must be positive");
  if (successes < 0 || successes > n) {
    throw new Error(`wilsonInterval: successes (${successes}) out of range for n=${n}`);
  }
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return {
    lower: Math.max(0, (centre - spread) / denom),
    upper: Math.min(1, (centre + spread) / denom),
  };
}

/**
 * `true` when a trend line may be emitted for this sample size.
 * Refuse below n=30; 30–49 is eligible but must be labelled "directional".
 */
export function trendEligible(n: number): boolean {
  return n >= TREND_MIN_N;
}

/** Honest label for a rate at this sample size: null (no trend), "directional", or "stable". */
export function trendLabel(n: number): "directional" | "stable" | null {
  if (n < TREND_MIN_N) return null;
  if (n < TREND_STABLE_N) return "directional";
  return "stable";
}

/**
 * A rate, or the explicit statement that we do not have one.
 * `kind: "single_observation"` deliberately has no `rate`/`interval` fields —
 * there is no code path that renders it as a percentage.
 */
export type RateDescription =
  | {
      kind: "rate";
      value: number;
      sample_size: number;
      interval: { lower: number; upper: number };
      trend_eligible: boolean;
      label: "directional" | "stable" | null;
    }
  | {
      kind: "single_observation";
      /** 1 or 0: what the single observation showed. Never a rate. */
      value: 0 | 1;
      sample_size: 1;
      label: "single observation";
    };

/** Describe `successes / n` honestly. Throws on n <= 0 or successes out of range. */
export function describeRate(successes: number, n: number): RateDescription {
  if (n <= 0) throw new Error(`describeRate: n must be positive (got ${n})`);
  if (successes < 0 || successes > n) {
    throw new Error(`describeRate: successes (${successes}) out of range for n=${n}`);
  }
  if (n === 1) {
    return { kind: "single_observation", value: successes === 1 ? 1 : 0, sample_size: 1, label: "single observation" };
  }
  const interval = wilsonInterval(successes, n);
  return {
    kind: "rate",
    value: successes / n,
    sample_size: n,
    interval,
    trend_eligible: trendEligible(n),
    label: trendLabel(n),
  };
}

/** Median of a list; empty input returns null. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
