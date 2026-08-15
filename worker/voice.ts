import {
  languageSchema,
  voiceControlSchema,
  type PipelineEventPayload,
} from "../shared/contracts";
import { AppError, toPipelineError } from "./errors";
import type { Env } from "./env";
import { assertVoiceTranscript, runPipeline } from "./orchestrator";
import { transcribeSarvam } from "./providers/sarvam";

const MAX_AUDIO_BYTES = 12 * 16_000 * 2;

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

  const audioChunks: Uint8Array[] = [];
  let audioBytes = 0;
  let started = false;
  let pipelineStarted = false;
  let failed = false;
  let inboundQueue = Promise.resolve();

  const send = (event: PipelineEventPayload) =>
    jsonSend(server, { ...event, requestId, atMs: performance.now() - sessionStarted });
  const fail = (error: unknown) => {
    if (failed) return;
    failed = true;
    send({ type: "pipeline.error", error: toPipelineError(error, requestId) });
    server.close(1011, "pipeline error");
  };

  const beginPipeline = async (transcript: string) => {
    if (pipelineStarted) return;
    pipelineStarted = true;
    const validatedTranscript = assertVoiceTranscript(transcript);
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
          if (started) throw new AppError("BAD_INPUT", "The speech session was already started.", { status: 400 });
          started = true;
          send({ type: "session.ready" });
          return;
        }
        if (control.type === "cancel") {
          server.close(1000, "cancelled");
          return;
        }
        if (!started) throw new AppError("STT_UNAVAILABLE", "The speech session was not started.", { stage: "stt", status: 400 });
        if (audioBytes === 0) throw new AppError("BAD_INPUT", "No audio was recorded.", { stage: "stt", status: 400 });
        const audio = new Uint8Array(audioBytes);
        let offset = 0;
        for (const chunk of audioChunks) {
          audio.set(chunk, offset);
          offset += chunk.byteLength;
        }
        await beginPipeline(await transcribeSarvam(audio, language, env));
        return;
      }

      if (!started) throw new AppError("STT_UNAVAILABLE", "The speech session was not started.", { stage: "stt", status: 400 });
      const audioFrame = await toAudioArrayBuffer(event.data);
      audioBytes += audioFrame.byteLength;
      if (audioBytes > MAX_AUDIO_BYTES) throw new AppError("AUDIO_TOO_LONG", "Recording exceeded the 12 second limit.", { stage: "stt", status: 413 });
      audioChunks.push(new Uint8Array(audioFrame));
    }).catch(fail);
  });

  return new Response(null, { status: 101, webSocket: client });
}
