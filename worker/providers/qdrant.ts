import { QdrantClient } from "@qdrant/js-client-rest";
import { z } from "zod";
import type { Citation, Language } from "../../shared/contracts";
import { reciprocalRankFusion } from "../../shared/rrf";
import { AppError } from "../errors";
import type { PipelineEnv } from "../env";
import { requireSecret } from "../env";
import { isTransientProviderError, withRetry } from "../retry";

const payloadSchema = z
  .object({
    parent_id: z.string(),
    chunk_id: z.string(),
    source_row_id: z.string(),
    passage_index: z.number().int().nonnegative(),
    english_text: z.string().min(1),
    hindi_text: z.string().min(1),
    malayalam_text: z.string().min(1),
    english_chunk: z.string().min(1),
  })
  .passthrough();

function localText(payload: z.infer<typeof payloadSchema>, language: Language): string {
  if (language === "hi-IN") return payload.hindi_text;
  if (language === "ml-IN") return payload.malayalam_text;
  return payload.english_text;
}

export async function retrieveEvidence(
  query: string,
  language: Language,
  env: PipelineEnv,
): Promise<Citation[]> {
  const url = requireSecret(env, "QDRANT_URL");
  const apiKey = requireSecret(env, "QDRANT_API_KEY");
  const client = new QdrantClient({ url, apiKey, timeout: 2_500, checkCompatibility: false });

  try {
    const minimumScore = Number.parseFloat(env.RETRIEVAL_MIN_SCORE || "0.5");
    if (!Number.isFinite(minimumScore) || minimumScore < -1 || minimumScore > 1) {
      throw new Error("RETRIEVAL_MIN_SCORE must be a finite cosine-similarity score between -1 and 1.");
    }
    const [dense, sparse] = await withRetry(
      () =>
        client.queryBatch(env.QDRANT_COLLECTION_ALIAS, {
          searches: [
            {
              query: { text: query, model: "sentence-transformers/all-minilm-l6-v2" },
              using: "dense_vector",
              limit: 24,
              score_threshold: minimumScore,
              with_payload: true,
            },
            {
              query: { text: query, model: "qdrant/bm25" },
              using: "bm25_sparse_vector",
              limit: 24,
              with_payload: true,
            },
          ],
        }),
      { attempts: 2, timeoutMs: 2_800, shouldRetry: isTransientProviderError },
    );

    if (dense.points.length === 0) return [];
    const fused = reciprocalRankFusion(
      [dense.points, sparse.points].map((ranking) =>
        ranking.map((point) => ({ key: String(point.id), value: point })),
      ),
    );
    const seenParents = new Set<string>();
    const citations: Citation[] = [];

    for (const result of fused) {
      const point = result.value;
      const payload = payloadSchema.parse(point.payload);
      if (seenParents.has(payload.parent_id)) continue;
      seenParents.add(payload.parent_id);
      citations.push({
        id: `S${citations.length + 1}`,
        parentId: payload.parent_id,
        chunkId: payload.chunk_id,
        sourceRowId: payload.source_row_id,
        passageIndex: payload.passage_index,
        language,
        text: localText(payload, language),
        englishText: payload.english_text,
        englishChunk: payload.english_chunk,
        score: result.score,
        strategy: "hybrid",
      });
      if (citations.length === 5) break;
    }
    return citations;
  } catch (error) {
    if (error instanceof AppError) throw error;
    const retryable = isTransientProviderError(error);
    const detail = error instanceof Error
      ? error.message.replaceAll(url, "[qdrant]").slice(0, 500)
      : String(error).slice(0, 500);
    console.warn(JSON.stringify({ event: "provider.qdrant.failure", errorName: error instanceof Error ? error.name : typeof error, detail, retryable }));
    throw new AppError("RETRIEVAL_UNAVAILABLE", "Evidence retrieval is temporarily unavailable.", {
      retryable,
      stage: "retrieve",
      status: 503,
    });
  }
}
