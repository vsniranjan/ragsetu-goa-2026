import { z } from "zod";
import {
  languageSchema,
  voiceControlSchema,
  type PipelineEventPayload,
} from "../shared/contracts";
import { AppError, toPipelineError } from "./errors";
import type { Env } from "./env";
import { assertVoiceTranscript, runPipeline } from "./orchestrator";
import { connectSarvam } from "./providers/sarvam";

const sarvamMessageSchema = z
  .object({
    type: z.string(),
    data: z
      .object({ transcript: z.string().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

const MAX_AUDIO_BYTES = 12 * 16_000 * 2;
const FLUSH_FALLBACK_MS = 750;
const FLUSH_TIMEOUT_MS = 5_000;

function encodeBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]!);
  return btoa(binary);
}

export async function toAudioArrayBuffer(data: unknown): Promise<ArrayBuffer> {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  }
  if (data instanceof Blob) return data.arrayBuffer();
  throw new AppError("BAD_INPUT", "Unsupported audio frame.", { stage: "stt", status: 400 });
}

function jsonSend(socket: WebSocket, value: unknown): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
}

export async function createVoiceSession(
  request: Request,
  env: Env,
): Promise<Response> {
  const language = languageSchema.parse(new URL(request.url).searchParams.get("language"));
  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);
  server.accept();
  const requestId = crypto.randomUUID();
  const sessionStarted = performance.now();

  let provider: WebSocket | null = null;
  let audioBytes = 0;
  let committed = false;
  let latestTranscript = "";
  let pipelineStarted = false;
  let providerFailure: AppError | null = null;
  let failed = false;
  let inboundQueue = Promise.resolve();
  let flushFallback: ReturnType<typeof setTimeout> | undefined;
  let flushTimeout: ReturnType<typeof setTimeout> | undefined;

  const clearFlushTimers = () => {
    if (flushFallback) clearTimeout(flushFallback);
    if (flushTimeout) clearTimeout(flushTimeout);
    flushFallback = undefined;
    flushTimeout = undefined;
  };

  const send = (event: PipelineEventPayload) =>
    jsonSend(server, { ...event, requestId, atMs: performance.now() - sessionStarted });
  const fail = (error: unknown) => {
    if (failed) return;
    failed = true;
    clearFlushTimers();
    send({ type: "pipeline.error", error: toPipelineError(error, requestId) });
    server.close(1011, "pipeline error");
    provider?.close(1011, "pipeline error");
  };

  const beginPipeline = async (transcript: string) => {
    if (pipelineStarted) return;
    pipelineStarted = true;
    clearFlushTimers();
    const validatedTranscript = assertVoiceTranscript(transcript);
    provider?.close(1000, "transcription complete");
    provider = null;
    await runPipeline(
      { query: validatedTranscript, language },
      env,
      {
        requestId,
        startedAt: sessionStarted,
        onNormalizedQuery: (normalizedQuery) =>
          send({ type: "transcript.final", transcript: validatedTranscript, normalizedQuery }),
        emit: (event) => jsonSend(server, event),
        initialTimings: [
          {
            stage: "stt",
            startedAtMs: 0,
            durationMs: performance.now() - sessionStarted,
            status: "completed",
          },
        ],
      },
    );
    server.close(1000, "complete");
  };

  server.addEventListener("message", (event) => {
    inboundQueue = inboundQueue.then(async () => {
      if (failed) return;
      if (typeof event.data === "string") {
        const control = voiceControlSchema.parse(JSON.parse(event.data));
        if (control.type === "start") {
          if (control.language !== language) throw new AppError("BAD_INPUT", "Language changed after the voice session opened.", { status: 400 });
          provider = await connectSarvam(language, env);
          provider.addEventListener("message", (providerEvent) => {
            try {
              if (typeof providerEvent.data !== "string") return;
              const message = sarvamMessageSchema.parse(JSON.parse(providerEvent.data));
              const transcript = message.data?.transcript?.trim();
              if (!transcript) return;
              latestTranscript = transcript;
              if (committed) void beginPipeline(transcript).catch(fail);
              else send({ type: "transcript.partial", transcript });
            } catch (error) {
              fail(error);
            }
          });
          provider.addEventListener("error", () => fail(new AppError("STT_UNAVAILABLE", "The speech provider connection failed.", { stage: "stt", retryable: true, status: 503 })));
          provider.addEventListener("close", (providerEvent) => {
            if (pipelineStarted) return;
            const detail = providerEvent.reason.trim() || "no reason provided";
            providerFailure = new AppError(
              "STT_UNAVAILABLE",
              `Sarvam closed the speech connection (${providerEvent.code}: ${detail}).`,
              { stage: "stt", retryable: true, status: 503 },
            );
            fail(providerFailure);
          });
          send({ type: "session.ready" });
          return;
        }
        if (control.type === "cancel") {
          provider?.close(1000, "cancelled");
          server.close(1000, "cancelled");
          return;
        }
        committed = true;
        if (!provider) throw new AppError("STT_UNAVAILABLE", "The speech session was not started.", { stage: "stt", status: 400 });
        provider.send(JSON.stringify({ type: "flush" }));
        flushTimeout = setTimeout(
          () => fail(new AppError("STT_UNAVAILABLE", "Speech transcription timed out after the audio flush.", { stage: "stt", retryable: true, status: 503 })),
          FLUSH_TIMEOUT_MS,
        );
        if (latestTranscript) {
          flushFallback = setTimeout(() => void beginPipeline(latestTranscript).catch(fail), FLUSH_FALLBACK_MS);
        }
        return;
      }

      if (!provider || provider.readyState !== WebSocket.OPEN) {
        throw providerFailure ?? new AppError("STT_UNAVAILABLE", "The speech provider is not ready.", { stage: "stt", status: 503 });
      }
      const audioFrame = await toAudioArrayBuffer(event.data);
      audioBytes += audioFrame.byteLength;
      if (audioBytes > MAX_AUDIO_BYTES) throw new AppError("AUDIO_TOO_LONG", "Recording exceeded the 12 second limit.", { stage: "stt", status: 413 });
      provider.send(
        JSON.stringify({
          audio: { data: encodeBase64(audioFrame), sample_rate: "16000", encoding: "audio/wav" },
        }),
      );
    }).catch(fail);
  });

  server.addEventListener("close", () => {
    clearFlushTimers();
    provider?.close(1000, "client closed");
  });
  return new Response(null, { status: 101, webSocket: client });
}
