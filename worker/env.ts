export interface Env {
  SARVAM_API_KEY?: string;
  GROQ_API_KEY?: string;
  QDRANT_URL?: string;
  QDRANT_API_KEY?: string;
  BENCHMARK_TOKEN?: string;
  QDRANT_COLLECTION_ALIAS: string;
  CORPUS_VERSION: string;
  VOICE_DAILY_LIMIT: string;
  RETRIEVAL_MIN_SCORE: string;
  QUOTA: DurableObjectNamespace;
  VOICE_RATE_LIMITER: RateLimit;
  QUERY_RATE_LIMITER: RateLimit;
  ASSETS: Fetcher;
}

export function requireSecret(env: Env, key: keyof Env): string {
  const value = env[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Missing required server configuration: ${key}.`);
  }
  return value;
}
