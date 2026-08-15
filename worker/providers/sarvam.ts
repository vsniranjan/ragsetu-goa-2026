import { z } from "zod";
import type { Language } from "../../shared/contracts";
import { AppError } from "../errors";
import type { PipelineEnv } from "../env";
import { requireSecret } from "../env";
import { isTransientProviderError, withRetry } from "../retry";

const sarvamResponseSchema = z
  .object({ transcript: z.string().trim().min(1) })
  .passthrough();

export async function transcribeSarvam(
  audio: Uint8Array,
  language: Language,
  env: PipelineEnv,
): Promise<string> {
  const apiKey = requireSecret(env, "SARVAM_API_KEY");

  try {
    return await withRetry(
      async (signal) => {
        const form = new FormData();
        const audioCopy = audio.slice().buffer as ArrayBuffer;
        form.set("file", new Blob([audioCopy], { type: "application/octet-stream" }), "question.pcm");
        form.set("model", "saaras:v3");
        form.set("mode", "transcribe");
        form.set("language_code", language);
        form.set("input_audio_codec", "pcm_s16le");

        const response = await fetch("https://api.sarvam.ai/speech-to-text", {
          method: "POST",
          headers: { "api-subscription-key": apiKey },
          body: form,
          signal,
        });
        if (!response.ok) throw new Error(`Sarvam HTTP ${response.status}`);
        return sarvamResponseSchema.parse(await response.json()).transcript;
      },
      { attempts: 2, timeoutMs: 8_000, shouldRetry: isTransientProviderError },
    );
  } catch (error) {
    throw new AppError("STT_UNAVAILABLE", "Speech transcription is temporarily unavailable.", {
      retryable: isTransientProviderError(error),
      stage: "stt",
      status: 503,
    });
  }
}
