import { describe, expect, it } from "vitest";
import { nearestRank, summarizeLatency } from "./latency";

describe("latency percentiles", () => {
  it("uses the documented nearest-rank method", () => {
    const sample = [90, 20, 80, 10, 70, 30, 60, 40, 50, 100];
    expect(nearestRank(sample, 50)).toBe(50);
    expect(nearestRank(sample, 70)).toBe(70);
    expect(summarizeLatency(sample)).toEqual({ p50: 50, p70: 70, p100: 100 });
  });

  it("rejects cherry-picked empty samples", () => {
    expect(() => summarizeLatency([])).toThrow("empty sample");
  });
});

