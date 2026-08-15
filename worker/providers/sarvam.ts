import { z } from "zod";
import type { Language } from "../../shared/contracts";
import { AppError } from "../errors";
import type { PipelineEnv } from "../env";
import { requireSecret } from "../env";
import { isTransientProviderError, withRetry } from "../retry";

const translationResponseSchema = z
  .object({ translated_text: z.string().min(1), source_language_code: z.string() })
  .passthrough();

export async function translateToEnglish(
  text: string,
  language: Exclude<Language, "en-IN">,
  env: PipelineEnv,
): Promise<string> {
  const apiKey = requireSecret(env, "SARVAM_API_KEY");
  try {
    return await withRetry(
      async (signal) => {
        const response = await fetch("https://api.sarvam.ai/translate", {
          method: "POST",
          headers: {
            "api-subscription-key": apiKey,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            input: text,
            source_language_code: language,
            target_language_code: "en-IN",
            model: "sarvam-translate:v1",
          }),
          signal,
        });
        if (!response.ok) throw new Error(`Sarvam translation HTTP ${response.status}`);
        return translationResponseSchema.parse(await response.json()).translated_text.trim();
      },
      { attempts: 2, timeoutMs: 2_000, shouldRetry: isTransientProviderError },
    );
  } catch (error) {
    throw new AppError("TRANSLATION_UNAVAILABLE", "Query translation is temporarily unavailable.", {
      retryable: isTransientProviderError(error),
      stage: "translate",
      status: 503,
    });
  }
}

export async function connectSarvam(
  language: Language,
  env: PipelineEnv,
): Promise<WebSocket> {
  const apiKey = requireSecret(env, "SARVAM_API_KEY");
  const mode = language === "en-IN" ? "transcribe" : "translate";
  const url = new URL("https://api.sarvam.ai/speech-to-text/ws");
  url.searchParams.set("language-code", language);
  url.searchParams.set("model", "saaras:v3");
  url.searchParams.set("mode", mode);
  url.searchParams.set("sample_rate", "16000");
  url.searchParams.set("input_audio_codec", "pcm_s16le");
  url.searchParams.set("flush_signal", "true");

  const response = await fetch(url, {
    headers: { Upgrade: "websocket", "Api-Subscription-Key": apiKey },
    signal: AbortSignal.timeout(3_000),
  });
  if (response.status !== 101 || !response.webSocket) {
    throw new AppError("STT_UNAVAILABLE", `Sarvam speech connection failed with HTTP ${response.status}.`, {
      retryable: response.status >= 500,
      stage: "stt",
      status: 503,
    });
  }
  response.webSocket.accept();
  return response.webSocket;
}
