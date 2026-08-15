import { describe, expect, it, vi } from "vitest";
import type { Citation } from "../shared/contracts";
import type { PipelineEnv } from "./env";
import { runPipeline, type PipelineTools } from "./orchestrator";

const citation: Citation = {
  id: "S1",
  parentId: "42:0",
  chunkId: "42:0:passage:0",
  sourceRowId: "17",
  passageIndex: 0,
  language: "en-IN",
  text: "Goa is located on the western coast of India.",
  englishText: "Goa is located on the western coast of India.",
  englishChunk: "Goa is located on the western coast of India.",
  score: 0.77,
  strategy: "hybrid",
};

const env = {
  SARVAM_API_KEY: "test-sarvam",
  GROQ_API_KEY: "test-groq",
  QDRANT_URL: "https://test.qdrant.invalid",
  QDRANT_API_KEY: "test-qdrant",
  CORPUS_VERSION: "msmarco-xi-validation-hash15k-v1",
  QDRANT_COLLECTION_ALIAS: "msmarco_xi_current",
  RETRIEVAL_MIN_SCORE: "0.5",
} satisfies PipelineEnv;

function tools(overrides: Partial<PipelineTools> = {}): Partial<PipelineTools> {
  return {
    translate: vi.fn(async (query) => query),
    safety: vi.fn(async () => ({ safe: true, category: null, reason: null })),
    retrieve: vi.fn(async () => [citation]),
    generate: vi.fn(async () => ({
      disposition: "answer" as const,
      answer: "Goa is on India's western coast.",
      reason: null,
      claims: [
        {
          text: "Goa is on India's western coast.",
          citationIds: ["S1"],
          evidenceQuote: "western coast of India",
        },
      ],
    })),
    ...overrides,
  };
}

describe("runPipeline", () => {
  it("returns a verified answer and emits real stage events", async () => {
    const events: string[] = [];
    const answer = await runPipeline(
      { query: "Where is Goa?", language: "en-IN" },
      env,
      { tools: tools(), emit: (event) => events.push(event.type) },
    );
    expect(answer.disposition).toBe("answer");
    expect(answer.citations).toHaveLength(1);
    expect(events).toContain("evidence.ready");
    expect(events.at(-1)).toBe("answer.final");
  });

  it("keeps voice stages and total latency on the recording-start clock", async () => {
    const startedAt = performance.now() - 25;
    const answer = await runPipeline(
      { query: "Where is Goa?", language: "en-IN" },
      env,
      {
        startedAt,
        initialTimings: [{ stage: "stt", startedAtMs: 0, durationMs: 25, status: "completed" }],
        tools: tools(),
      },
    );
    expect(answer.totalMs).toBeGreaterThanOrEqual(25);
    expect(answer.timings.find((timing) => timing.stage === "safety")?.startedAtMs).toBeGreaterThanOrEqual(25);
  });

  it("fails closed when the safety gate refuses", async () => {
    const generate = vi.fn();
    const answer = await runPipeline(
      { query: "unsafe request", language: "en-IN" },
      env,
      { tools: tools({ safety: vi.fn(async () => ({ safe: false, category: "violence", reason: "unsafe" })), generate }) },
    );
    expect(answer.disposition).toBe("refuse");
    expect(generate).not.toHaveBeenCalled();
  });

  it("withholds an answer when the exact quote validator fails", async () => {
    const answer = await runPipeline(
      { query: "Where is Goa?", language: "en-IN" },
      env,
      {
        tools: tools({
          generate: vi.fn(async () => ({
            disposition: "answer" as const,
            answer: "Invented answer",
            reason: null,
            claims: [{ text: "Invented", citationIds: ["S1"], evidenceQuote: "not present" }],
          })),
        }),
      },
    );
    expect(answer.disposition).toBe("insufficient_context");
    expect(answer.answer).toBeNull();
  });
});
