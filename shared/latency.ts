export interface Percentiles {
  p50: number;
  p70: number;
  p100: number;
}

export function nearestRank(values: number[], percentile: number): number {
  if (values.length === 0) throw new Error("Cannot calculate a percentile for an empty sample.");
  if (percentile <= 0 || percentile > 100) throw new Error("Percentile must be in (0, 100].");
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.ceil((percentile / 100) * sorted.length) - 1;
  return sorted[index]!;
}

export function summarizeLatency(values: number[]): Percentiles {
  return {
    p50: nearestRank(values, 50),
    p70: nearestRank(values, 70),
    p100: nearestRank(values, 100),
  };
}

