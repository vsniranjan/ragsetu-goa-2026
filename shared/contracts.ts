import { z } from "zod";

export const languageSchema = z.enum(["en-IN", "hi-IN", "ml-IN"]);
export type Language = z.infer<typeof languageSchema>;

export const queryInputSchema = z
  .object({
    query: z.string().trim().min(2).max(500),
    language: languageSchema,
  })
  .strict();
export type QueryInput = z.infer<typeof queryInputSchema>;

export const errorCodeSchema = z.enum([
  "BAD_INPUT",
  "UNSUPPORTED_LANGUAGE",
  "AUDIO_TOO_LONG",
  "MIC_UNAVAILABLE",
  "STT_UNAVAILABLE",
  "TRANSLATION_UNAVAILABLE",
  "SAFETY_UNAVAILABLE",
  "UNSAFE_INPUT",
  "RATE_LIMITED",
  "DAILY_QUOTA",
  "NO_GROUNDED_CONTEXT",
  "RETRIEVAL_UNAVAILABLE",
  "GENERATION_UNAVAILABLE",
  "GROUNDING_FAILED",
  "CANCELLED",
  "INTERNAL",
]);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export const stageNameSchema = z.enum([
  "stt",
  "translate",
  "safety",
  "retrieve",
  "generate",
  "ground",
]);
export type StageName = z.infer<typeof stageNameSchema>;

export const stageTimingSchema = z
  .object({
    stage: stageNameSchema,
    startedAtMs: z.number().nonnegative(),
    durationMs: z.number().nonnegative(),
    status: z.enum(["completed", "failed", "skipped"]),
  })
  .strict();
export type StageTiming = z.infer<typeof stageTimingSchema>;

export const citationSchema = z
  .object({
    id: z.string().min(1),
    parentId: z.string().min(1),
    chunkId: z.string().min(1),
    sourceRowId: z.string().min(1),
    passageIndex: z.number().int().nonnegative(),
    language: languageSchema,
    text: z.string().min(1),
    englishText: z.string().min(1),
    englishChunk: z.string().min(1),
    score: z.number(),
    strategy: z.enum(["dense", "bm25", "hybrid"]),
  })
  .strict();
export type Citation = z.infer<typeof citationSchema>;

export const answerClaimSchema = z
  .object({
    text: z.string().min(1),
    citationIds: z.array(z.string().min(1)).min(1).max(3),
    evidenceQuote: z.string().min(3).max(360),
  })
  .strict();
export type AnswerClaim = z.infer<typeof answerClaimSchema>;

export const answerEnvelopeSchema = z
  .object({
    requestId: z.string().uuid(),
    disposition: z.enum(["answer", "insufficient_context", "refuse"]),
    language: languageSchema,
    normalizedQuery: z.string(),
    answer: z.string().nullable(),
    reason: z.string().nullable(),
    claims: z.array(answerClaimSchema).max(6),
    citations: z.array(citationSchema).max(5),
    timings: z.array(stageTimingSchema),
    totalMs: z.number().nonnegative(),
    corpusVersion: z.string().min(1),
  })
  .strict();
export type AnswerEnvelope = z.infer<typeof answerEnvelopeSchema>;

export const pipelineErrorSchema = z
  .object({
    requestId: z.string().uuid(),
    code: errorCodeSchema,
    message: z.string().min(1),
    retryable: z.boolean(),
    stage: stageNameSchema.nullable(),
  })
  .strict();
export type PipelineError = z.infer<typeof pipelineErrorSchema>;

const eventBase = {
  requestId: z.string().uuid(),
  atMs: z.number().nonnegative(),
};

export const pipelineEventSchema = z.discriminatedUnion("type", [
  z.object({ ...eventBase, type: z.literal("session.ready") }).strict(),
  z
    .object({
      ...eventBase,
      type: z.literal("transcript.partial"),
      transcript: z.string(),
    })
    .strict(),
  z
    .object({
      ...eventBase,
      type: z.literal("transcript.final"),
      transcript: z.string(),
      normalizedQuery: z.string(),
    })
    .strict(),
  z
    .object({
      ...eventBase,
      type: z.literal("stage.started"),
      stage: stageNameSchema,
    })
    .strict(),
  z
    .object({
      ...eventBase,
      type: z.literal("stage.completed"),
      stage: stageNameSchema,
      durationMs: z.number().nonnegative(),
    })
    .strict(),
  z
    .object({
      ...eventBase,
      type: z.literal("evidence.ready"),
      citations: z.array(citationSchema),
    })
    .strict(),
  z
    .object({
      ...eventBase,
      type: z.literal("answer.final"),
      answer: answerEnvelopeSchema,
    })
    .strict(),
  z
    .object({
      ...eventBase,
      type: z.literal("pipeline.error"),
      error: pipelineErrorSchema,
    })
    .strict(),
]);
export type PipelineEvent = z.infer<typeof pipelineEventSchema>;
export type PipelineEventPayload = {
  [Type in PipelineEvent["type"]]: Omit<Extract<PipelineEvent, { type: Type }>, "requestId" | "atMs">;
}[PipelineEvent["type"]];

export const voiceControlSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("start"),
      language: languageSchema,
      sampleRate: z.literal(16_000),
    })
    .strict(),
  z.object({ type: z.literal("commit") }).strict(),
  z.object({ type: z.literal("cancel") }).strict(),
]);
export type VoiceControl = z.infer<typeof voiceControlSchema>;

export const benchmarkSummarySchema = z
  .object({
    generatedAt: z.string().datetime(),
    gitSha: z.string().min(7),
    corpusVersion: z.string(),
    sampleCount: z.number().int().positive(),
    successfulCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    warmupsExcluded: z.number().int().nonnegative(),
    environment: z
      .object({
        baseUrl: z.string().url(),
        region: z.string().min(1),
        providers: z
          .object({ stt: z.string(), retrieval: z.string(), generation: z.string() })
          .strict(),
      })
      .strict(),
    metrics: z.record(
      z.string(),
      z.object({ p50: z.number(), p70: z.number(), p100: z.number() }).strict(),
    ),
    byLanguage: z.record(
      languageSchema,
      z.record(
        z.string(),
        z.object({ p50: z.number(), p70: z.number(), p100: z.number() }).strict(),
      ),
    ),
    retrieval: z
      .object({ recallAt5: z.number().min(0).max(1), mrrAt10: z.number().min(0).max(1) })
      .strict(),
    failures: z.array(
      z
        .object({
          queryId: z.string(),
          language: languageSchema,
          code: z.string(),
          terminalMs: z.number().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();
export type BenchmarkSummary = z.infer<typeof benchmarkSummarySchema>;
