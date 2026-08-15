import { describe, expect, it } from "vitest";
import { chunkPassage } from "./chunking";

describe("chunkPassage", () => {
  it("preserves a short passage as one canonical chunk", () => {
    const chunks = chunkPassage("A short passage with complete context.", "parent-1");
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ kind: "passage", parentId: "parent-1" });
  });

  it("uses sentence windows for a long, well-formed passage", () => {
    const sentence = "This sentence contains enough useful words to exercise the adaptive window strategy correctly. ";
    const chunks = chunkPassage(sentence.repeat(30), "parent-2", {
      shortPassageTokens: 30,
      targetTokens: 35,
      maxTokens: 45,
      overlapTokens: 8,
    });
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((chunk) => chunk.kind === "sentence-window")).toBe(true);
  });

  it("falls back to overlapping token windows for an oversized sentence", () => {
    const passage = `${"word ".repeat(90)}.`;
    const chunks = chunkPassage(passage, "parent-3", {
      shortPassageTokens: 20,
      targetTokens: 30,
      maxTokens: 40,
      overlapTokens: 10,
    });
    expect(chunks.length).toBe(3);
    expect(chunks.every((chunk) => chunk.kind === "token-overflow")).toBe(true);
    expect(chunks[1]!.startToken).toBe(30);
  });
});

