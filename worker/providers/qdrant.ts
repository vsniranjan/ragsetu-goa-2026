import { QdrantClient } from "@qdrant/js-client-rest";
import { z } from "zod";
import type { Citation, Language } from "../../shared/contracts";
import { AppError } from "../errors";
import type { Env } from "../env";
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
  env: Env,
): Promise<Citation[]> {
  const url = requireSecret(env, "QDRANT_URL");
  const apiKey = requireSecret(env, "QDRANT_API_KEY");
  const client = new QdrantClient({ url, apiKey, timeout: 1_500, checkCompatibility: false });

  try {
    const result = await withRetry(
      () =>
        client.query(env.QDRANT_COLLECTION_ALIAS, {
          prefetch: [
            {
              query: { text: query, model: "sentence-transformers/all-minilm-l6-v2" },
              using: "dense_vector",
              limit: 24,
            },
            {
              query: { text: query, model: "qdrant/bm25" },
              using: "bm25_sparse_vector",
              limit: 24,
            },
          ],
          query: { fusion: "rrf" },
          limit: 16,
          with_payload: true,
        }),
      { attempts: 2, timeoutMs: 1_800, shouldRetry: isTransientProviderError },
    );

    const minimumScore = Number.parseFloat(env.RETRIEVAL_MIN_SCORE || "0.2");
    const seenParents = new Set<string>();
    const citations: Citation[] = [];

    for (const point of result.points) {
      const payload = payloadSchema.parse(point.payload);
      if (seenParents.has(payload.parent_id) || point.score < minimumScore) continue;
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
        score: point.score,
        strategy: "hybrid",
      });
      if (citations.length === 5) break;
    }
    return citations;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("RETRIEVAL_UNAVAILABLE", "Evidence retrieval is temporarily unavailable.", {
      retryable: isTransientProviderError(error),
      stage: "retrieve",
      status: 503,
    });
  }
}

