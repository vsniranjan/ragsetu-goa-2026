import { describe, expect, it } from "vitest";
import type { AnswerClaim, Citation } from "./contracts";
import { validateGrounding } from "./grounding";

const citation: Citation = {
  id: "S1",
  parentId: "p1",
  chunkId: "c1",
  sourceRowId: "row-1",
  passageIndex: 0,
  language: "en-IN",
  text: "The retrieved passage contains direct evidence for this statement.",
  englishText: "The retrieved passage contains direct evidence for this statement.",
  englishChunk: "direct evidence",
  score: 0.8,
  strategy: "hybrid",
};

describe("validateGrounding", () => {
  it("accepts an exact quotation from a cited source", () => {
    const claims: AnswerClaim[] = [
      { text: "A grounded claim.", citationIds: ["S1"], evidenceQuote: "direct evidence" },
    ];
    expect(validateGrounding(claims, [citation])).toEqual({ grounded: true, failures: [] });
  });

  it("rejects invented evidence", () => {
    const claims: AnswerClaim[] = [
      { text: "An ungrounded claim.", citationIds: ["S1"], evidenceQuote: "not in the passage" },
    ];
    expect(validateGrounding(claims, [citation]).grounded).toBe(false);
  });

  it("accepts an exact quote with equivalent Unicode typography", () => {
    const typographicCitation = { ...citation, text: "Renewed for a 13-episode season on December 15, 2015." };
    const claims: AnswerClaim[] = [
      {
        text: "The season was renewed.",
        citationIds: ["S1"],
        evidenceQuote: "13‑episode season on December 15, 2015",
      },
    ];
    expect(validateGrounding(claims, [typographicCitation])).toEqual({ grounded: true, failures: [] });
  });
});
