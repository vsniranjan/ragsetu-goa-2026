import type { Language } from "../../shared/contracts";
import { AppError } from "../errors";
import type { PipelineEnv } from "../env";
import { requireSecret } from "../env";

export async function connectSarvam(
  language: Language,
  env: PipelineEnv,
): Promise<WebSocket> {
  const apiKey = requireSecret(env, "SARVAM_API_KEY");
  const url = new URL("https://api.sarvam.ai/speech-to-text/ws");
  url.searchParams.set("language-code", language);
  url.searchParams.set("model", "saaras:v3");
  url.searchParams.set("mode", "transcribe");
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
