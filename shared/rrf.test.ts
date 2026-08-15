import { describe, expect, it } from "vitest";
import { reciprocalRankFusion } from "./rrf";

describe("reciprocalRankFusion", () => {
  it("rewards evidence found by both dense and lexical retrieval", () => {
    const fused = reciprocalRankFusion([
      [
        { key: "dense-only", value: "dense-only" },
        { key: "shared", value: "shared" },
      ],
      [
        { key: "shared", value: "shared" },
        { key: "lexical-only", value: "lexical-only" },
      ],
    ]);
    expect(fused.map((item) => item.key)).toEqual(["shared", "dense-only", "lexical-only"]);
    expect(fused[0]?.score).toBeCloseTo(5 / 6);
  });

  it("rejects an invalid rank constant", () => {
    expect(() => reciprocalRankFusion([], 0)).toThrow("positive finite");
  });
});
