import type { Language } from "../../shared/contracts";
import { AppError } from "../errors";
import type { PipelineEnv } from "../env";
import { requireSecret } from "../env";

const OPEN_TIMEOUT_MS = 3_000;

async function waitForOpen(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.OPEN) return;
  if (socket.readyState !== WebSocket.CONNECTING) {
    throw new AppError("STT_UNAVAILABLE", "Sarvam closed the speech connection before it became ready.", {
      retryable: true,
      stage: "stt",
      status: 503,
    });
  }

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      socket.removeEventListener("open", handleOpen);
      socket.removeEventListener("close", handleClose);
      socket.removeEventListener("error", handleError);
    };
    const fail = (message: string) => {
      cleanup();
      reject(new AppError("STT_UNAVAILABLE", message, { retryable: true, stage: "stt", status: 503 }));
    };
    const handleOpen = () => {
      cleanup();
      resolve();
    };
    const handleClose = () => fail("Sarvam closed the speech connection before it became ready.");
    const handleError = () => fail("Sarvam failed while opening the speech connection.");
    const timeout = setTimeout(
      () => fail("Sarvam speech connection timed out while opening."),
      OPEN_TIMEOUT_MS,
    );

    socket.addEventListener("open", handleOpen);
    socket.addEventListener("close", handleClose);
    socket.addEventListener("error", handleError);
  });
}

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
  await waitForOpen(response.webSocket);
  return response.webSocket;
}
