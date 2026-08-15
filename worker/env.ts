export type Env = Cloudflare.Env;
export type PipelineEnv = Pick<
  Env,
  | "SARVAM_API_KEY"
  | "GROQ_API_KEY"
  | "QDRANT_URL"
  | "QDRANT_API_KEY"
  | "QDRANT_COLLECTION_ALIAS"
  | "CORPUS_VERSION"
  | "RETRIEVAL_MIN_SCORE"
>;

type SecretKey = "SARVAM_API_KEY" | "GROQ_API_KEY" | "QDRANT_URL" | "QDRANT_API_KEY" | "BENCHMARK_TOKEN";

export function requireSecret<Key extends SecretKey>(env: Pick<Env, Key>, key: Key): string {
  const value = env[key];
  if (value.trim() === "") {
    throw new Error(`Missing required server configuration: ${key}.`);
  }
  return value;
}
