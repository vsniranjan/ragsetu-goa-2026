import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { QdrantClient } from "@qdrant/js-client-rest";
import WebSocket from "ws";
import { z } from "zod";
import {
  benchmarkSummarySchema,
  pipelineEventSchema,
  type BenchmarkSummary,
  type Language,
  type StageName,
} from "../shared/contracts";
import { summarizeLatency } from "../shared/latency";
import { reciprocalRankFusion } from "../shared/rrf";
import { corpusParentId, readBenchmarkCandidates, type BenchmarkCandidate } from "./lib/corpus";
import { loadLocalConfiguration, requiredEnvironment } from "./lib/config";

interface Fixture {
  candidate: BenchmarkCandidate;
  language: Language;
  text: string;
  audioPath: string;
}

interface Measurement {
  queryId: string;
  language: Language;
  success: boolean;
  code: string | null;
  recordingStartToFinal: number;
  commitToFinal: number;
  transcriptToFinal: number;
  stages: Partial<Record<StageName, number>>;
}

const languages: Language[] = ["en-IN", "hi-IN", "ml-IN"];
const minimumFixtureIntervalMs = 12_000;
const audioDirectory = resolve(".bench/audio");
const resultsDirectory = resolve("benchmarks/runs");
const publicBenchmarkDirectory = resolve("public/benchmarks");

loadLocalConfiguration();
const sarvamApiKey = requiredEnvironment("SARVAM_API_KEY");
const baseUrl = requiredEnvironment("BENCHMARK_BASE_URL").replace(/\/$/u, "");
const region = requiredEnvironment("BENCHMARK_REGION");
const benchmarkToken = requiredEnvironment("BENCHMARK_TOKEN");
const qdrantUrl = requiredEnvironment("QDRANT_URL");
const qdrantApiKey = requiredEnvironment("QDRANT_API_KEY");
const collection = process.env.QDRANT_COLLECTION_ALIAS?.trim() || "msmarco_xi_current";
const corpusVersion = process.env.CORPUS_VERSION?.trim() || "msmarco-xi-validation-hash15k-v1";
const retrievalMinimumScore = Number.parseFloat(process.env.RETRIEVAL_MIN_SCORE?.trim() || "0.5");
if (!Number.isFinite(retrievalMinimumScore) || retrievalMinimumScore < -1 || retrievalMinimumScore > 1) {
  throw new Error("RETRIEVAL_MIN_SCORE must be a finite cosine-similarity score between -1 and 1.");
}

function question(candidate: BenchmarkCandidate, language: Language): string {
  if (language === "hi-IN") return candidate.hindiQuery;
  if (language === "ml-IN") return candidate.malayalamQuery;
  return candidate.englishQuery;
}

async function synthesizeAudio(text: string, language: Language, destination: string): Promise<void> {
  if (existsSync(destination)) return;
  const response = await fetch("https://api.sarvam.ai/text-to-speech", {
    method: "POST",
    headers: { "api-subscription-key": sarvamApiKey, "content-type": "application/json" },
    body: JSON.stringify({
      text,
      language_code: language,
      model: "bulbul:v3",
      speaker: "shubh",
      pace: 1,
      speech_sample_rate: 16_000,
      output_audio_codec: "wav",
      temperature: 0.3,
    }),
  });
  if (!response.ok) throw new Error(`Sarvam TTS failed with HTTP ${response.status}.`);
  const body = z.object({ audios: z.array(z.string()).min(1) }).passthrough().parse(await response.json());
  await writeFile(destination, Buffer.from(body.audios[0]!, "base64"));
}

function pcmData(wav: Buffer): Buffer {
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Benchmark fixture is not a WAV file.");
  }
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const id = wav.toString("ascii", offset, offset + 4);
    const length = wav.readUInt32LE(offset + 4);
    if (id === "data") return wav.subarray(offset + 8, offset + 8 + length);
    offset += 8 + length + (length % 2);
  }
  throw new Error("Benchmark WAV has no data chunk.");
}

function wait(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function runVoiceFixture(fixture: Fixture): Promise<Measurement> {
  const websocketUrl = `${baseUrl.replace(/^http/u, "ws")}/api/voice?language=${fixture.language}`;
  const audio = pcmData(await readFile(fixture.audioPath));

  return new Promise((resolvePromise, reject) => {
    const socket = new WebSocket(websocketUrl, { headers: { Authorization: `Bearer ${benchmarkToken}` } });
    let recordingStart = 0;
    let commitAt = 0;
    let transcriptAt = 0;
    let terminal = false;
    let playbackStarted = false;
    const timeout = setTimeout(() => {
      socket.terminate();
      reject(new Error(`Voice benchmark timed out for ${fixture.candidate.queryId}/${fixture.language}.`));
    }, 30_000);

    const finish = (measurement: Measurement) => {
      if (terminal) return;
      terminal = true;
      clearTimeout(timeout);
      socket.close(1000, "benchmark complete");
      resolvePromise(measurement);
    };

    socket.on("open", () => {
      socket.send(JSON.stringify({ type: "start", language: fixture.language, sampleRate: 16_000 }));
    });
    socket.on("message", (data) => {
      let event;
      try {
        event = pipelineEventSchema.parse(JSON.parse(data.toString()));
      } catch (error) {
        reject(error);
        return;
      }

      if (event.type === "session.ready" && !playbackStarted) {
        playbackStarted = true;
        void (async () => {
          recordingStart = performance.now();
          const frameBytes = 640;
          for (let offset = 0; offset < audio.length; offset += frameBytes) {
            socket.send(audio.subarray(offset, Math.min(offset + frameBytes, audio.length)));
            await wait(20);
          }
          commitAt = performance.now();
          socket.send(JSON.stringify({ type: "commit" }));
        })().catch(reject);
      } else if (event.type === "transcript.final") {
        transcriptAt = performance.now();
      } else if (event.type === "answer.final") {
        const finalAt = performance.now();
        finish({
          queryId: fixture.candidate.queryId,
          language: fixture.language,
          success: true,
          code: null,
          recordingStartToFinal: finalAt - recordingStart,
          commitToFinal: finalAt - commitAt,
          transcriptToFinal: finalAt - transcriptAt,
          stages: Object.fromEntries(event.answer.timings.map((timing) => [timing.stage, timing.durationMs])),
        });
      } else if (event.type === "pipeline.error") {
        const finalAt = performance.now();
        console.warn(`Pipeline error ${event.error.code}: ${event.error.message}`);
        finish({
          queryId: fixture.candidate.queryId,
          language: fixture.language,
          success: false,
          code: event.error.code,
          recordingStartToFinal: finalAt - recordingStart,
          commitToFinal: commitAt > 0 ? finalAt - commitAt : finalAt - recordingStart,
          transcriptToFinal: transcriptAt > 0 ? finalAt - transcriptAt : 0,
          stages: {},
        });
      }
    });
    socket.on("error", reject);
  });
}

async function runPacedVoiceFixture(fixture: Fixture): Promise<Measurement> {
  const startedAt = performance.now();
  try {
    return await runVoiceFixture(fixture);
  } finally {
    await wait(Math.max(0, minimumFixtureIntervalMs - (performance.now() - startedAt)));
  }
}

function stageValues(measurements: Measurement[], stage: StageName): number[] {
  return measurements.flatMap((measurement) => {
    const value = measurement.stages[stage];
    return measurement.success && value !== undefined ? [value] : [];
  });
}

async function retrievalQuality(candidates: BenchmarkCandidate[]): Promise<{ recallAt5: number; mrrAt10: number }> {
  const client = new QdrantClient({ url: qdrantUrl, apiKey: qdrantApiKey, timeout: 5_000 });
  let recalled = 0;
  let reciprocalRank = 0;
  for (const candidate of candidates) {
    const [dense, sparse] = await client.queryBatch(collection, {
      searches: [
        { query: { text: candidate.englishQuery, model: "sentence-transformers/all-minilm-l6-v2" }, using: "dense_vector", score_threshold: retrievalMinimumScore, limit: 24, with_payload: ["parent_id"] },
        { query: { text: candidate.englishQuery, model: "qdrant/bm25" }, using: "bm25_sparse_vector", limit: 24, with_payload: ["parent_id"] },
      ],
    });
    if (dense.points.length === 0) continue;
    const results = reciprocalRankFusion(
      [dense.points, sparse.points].map((ranking) =>
        ranking.map((point) => ({ key: String(point.id), value: point })),
      ),
    ).slice(0, 10);
    const relevant = new Set(candidate.selectedPassageIndexes.map((index) => corpusParentId(candidate, index)));
    const rank = results.findIndex((result) => relevant.has(String(result.value.payload?.parent_id))) + 1;
    if (rank > 0 && rank <= 5) recalled += 1;
    if (rank > 0) reciprocalRank += 1 / rank;
  }
  return { recallAt5: recalled / candidates.length, mrrAt10: reciprocalRank / candidates.length };
}

await mkdir(audioDirectory, { recursive: true });
await mkdir(resultsDirectory, { recursive: true });
await mkdir(publicBenchmarkDirectory, { recursive: true });
const candidates = await readBenchmarkCandidates(15);
if (candidates.length !== 15) throw new Error(`Expected 15 benchmark candidates, received ${candidates.length}.`);
const fixtures: Fixture[] = candidates.flatMap((candidate) =>
  languages.map((language) => ({
    candidate,
    language,
    text: question(candidate, language),
    audioPath: resolve(audioDirectory, `${candidate.queryId}-${language}.wav`),
  })),
);

for (const [index, fixture] of fixtures.entries()) {
  if (!existsSync(fixture.audioPath)) {
    console.log(`Synthesizing fixture ${index + 1}/${fixtures.length}`);
    await synthesizeAudio(fixture.text, fixture.language, fixture.audioPath);
    await wait(600);
  }
}

console.log("Running three excluded warm-ups...");
for (const language of languages) {
  const warmup = await runPacedVoiceFixture(fixtures.find((fixture) => fixture.language === language)!);
  if (!warmup.success) {
    throw new Error(`Warm-up failed for ${language}: ${warmup.code ?? "UNKNOWN_FAILURE"}.`);
  }
}

const measurements: Measurement[] = [];
for (const [index, fixture] of fixtures.entries()) {
  console.log(`Measuring ${index + 1}/${fixtures.length}: ${fixture.candidate.queryId}/${fixture.language}`);
  try {
    const measurement = await runPacedVoiceFixture(fixture);
    measurements.push(measurement);
    if (!measurement.success) console.warn(`Measurement failed: ${measurement.queryId}/${measurement.language}: ${measurement.code ?? "UNKNOWN_FAILURE"}`);
  } catch (error) {
    measurements.push({
      queryId: fixture.candidate.queryId,
      language: fixture.language,
      success: false,
      code: error instanceof Error ? error.message : "UNKNOWN_FAILURE",
      recordingStartToFinal: 30_000,
      commitToFinal: 30_000,
      transcriptToFinal: 0,
      stages: {},
    });
  }
}

const successful = measurements.filter((measurement) => measurement.success);
if (successful.length === 0) throw new Error("All benchmark attempts failed; no percentile report was written.");
const metricValues: Record<string, number[]> = {
  recordingStartToFinal: successful.map((item) => item.recordingStartToFinal),
  commitToFinal: successful.map((item) => item.commitToFinal),
  transcriptToFinal: successful.map((item) => item.transcriptToFinal),
  retrieval: stageValues(successful, "retrieve"),
  safety: stageValues(successful, "safety"),
  generation: stageValues(successful, "generate"),
  ground: stageValues(successful, "ground"),
};
const metrics = Object.fromEntries(
  Object.entries(metricValues).map(([name, values]) => [name, summarizeLatency(values)]),
);
const byLanguage = Object.fromEntries(
  languages.map((language) => {
    const languageRuns = successful.filter((item) => item.language === language);
    return [
      language,
      {
        recordingStartToFinal: summarizeLatency(languageRuns.map((item) => item.recordingStartToFinal)),
        commitToFinal: summarizeLatency(languageRuns.map((item) => item.commitToFinal)),
        transcriptToFinal: summarizeLatency(languageRuns.map((item) => item.transcriptToFinal)),
      },
    ];
  }),
);
const retrieval = await retrievalQuality(candidates);
const gitSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const summary: BenchmarkSummary = benchmarkSummarySchema.parse({
  generatedAt: new Date().toISOString(),
  gitSha,
  corpusVersion,
  sampleCount: measurements.length,
  successfulCount: successful.length,
  failedCount: measurements.length - successful.length,
  warmupsExcluded: 3,
  environment: {
    baseUrl,
    region,
    providers: {
      stt: "Sarvam Saaras v3",
      retrieval: "Qdrant MiniLM + BM25 RRF",
      generation: "Groq GPT-OSS 20B",
    },
  },
  metrics,
  byLanguage,
  retrieval,
  failures: measurements
    .filter((item) => !item.success)
    .map((item) => ({ queryId: item.queryId, language: item.language, code: item.code ?? "UNKNOWN", terminalMs: item.recordingStartToFinal })),
});

const stamp = summary.generatedAt.replaceAll(/[:.]/gu, "-");
const json = `${JSON.stringify(summary, null, 2)}\n`;
await writeFile(resolve(resultsDirectory, `${stamp}.json`), json, "utf8");
await writeFile(resolve("benchmarks/latest.json"), json, "utf8");
await writeFile(resolve(publicBenchmarkDirectory, "latest.json"), json, "utf8");
await writeFile(
  resolve("benchmarks/report.md"),
  `# RAGSetu benchmark\n\nGenerated: ${summary.generatedAt}\n\nGit SHA: \`${summary.gitSha}\`\n\nSamples: ${summary.successfulCount}/${summary.sampleCount} successful, with ${summary.warmupsExcluded} warm-ups excluded.\n\n| Metric | P50 | P70 | P100 |\n| --- | ---: | ---: | ---: |\n${Object.entries(summary.metrics).map(([name, values]) => `| ${name} | ${values.p50.toFixed(1)} ms | ${values.p70.toFixed(1)} ms | ${values.p100.toFixed(1)} ms |`).join("\n")}\n\nRetrieval Recall@5: ${summary.retrieval.recallAt5.toFixed(3)}\n\nRetrieval MRR@10: ${summary.retrieval.mrrAt10.toFixed(3)}\n`,
  "utf8",
);
console.log(json);
