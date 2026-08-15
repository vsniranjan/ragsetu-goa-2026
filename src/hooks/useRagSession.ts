import { useCallback, useEffect, useRef, useState } from "react";
import {
  answerEnvelopeSchema,
  pipelineErrorSchema,
  pipelineEventSchema,
  type AnswerEnvelope,
  type Citation,
  type Language,
  type PipelineError,
  type StageName,
  type StageTiming,
} from "../../shared/contracts";
import workletUrl from "../audio/pcm-worklet.ts?worker&url";

export type SessionStatus =
  | "idle"
  | "requesting-mic"
  | "connecting"
  | "recording"
  | "transcribing"
  | StageName
  | "complete"
  | "error";

interface SessionState {
  status: SessionStatus;
  answer: AnswerEnvelope | null;
  citations: Citation[];
  transcript: string;
  timings: StageTiming[];
  error: PipelineError | null;
  audioLevel: number;
  recordingSeconds: number;
}

const initialState: SessionState = {
  status: "idle",
  answer: null,
  citations: [],
  transcript: "",
  timings: [],
  error: null,
  audioLevel: 0,
  recordingSeconds: 0,
};

interface AudioResources {
  context: AudioContext;
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  worklet: AudioWorkletNode;
  mute: GainNode;
}

function localError(code: PipelineError["code"], message: string): PipelineError {
  return {
    requestId: crypto.randomUUID(),
    code,
    message,
    retryable: false,
    stage: code === "MIC_UNAVAILABLE" ? "stt" : null,
  };
}

export function useRagSession() {
  const [state, setState] = useState<SessionState>(initialState);
  const socketRef = useRef<WebSocket | null>(null);
  const audioRef = useRef<AudioResources | null>(null);
  const timerRef = useRef<number | null>(null);
  const recordingStartedRef = useRef(0);
  const stopVoiceRef = useRef<() => void>(() => undefined);

  const releaseAudio = useCallback(async () => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = null;
    const audio = audioRef.current;
    audioRef.current = null;
    if (!audio) return;
    audio.worklet.disconnect();
    audio.source.disconnect();
    audio.mute.disconnect();
    audio.stream.getTracks().forEach((track) => track.stop());
    await audio.context.close();
  }, []);

  const cancel = useCallback(() => {
    void releaseAudio();
    const socket = socketRef.current;
    socketRef.current = null;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "cancel" }));
    socket?.close(1000, "cancelled");
    setState(initialState);
  }, [releaseAudio]);

  useEffect(() => () => cancel(), [cancel]);

  const stopVoice = useCallback(() => {
    const socket = socketRef.current;
    if (!socket || state.status !== "recording") return;
    void releaseAudio();
    socket.send(JSON.stringify({ type: "commit" }));
    setState((current) => ({ ...current, status: "transcribing", audioLevel: 0 }));
  }, [releaseAudio, state.status]);

  stopVoiceRef.current = stopVoice;

  const startVoice = useCallback(
    async (language: Language) => {
      cancel();
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
        setState({ ...initialState, status: "error", error: localError("MIC_UNAVAILABLE", "This browser cannot capture microphone audio.") });
        return;
      }

      setState({ ...initialState, status: "requesting-mic" });
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
        });
      } catch {
        setState({ ...initialState, status: "error", error: localError("MIC_UNAVAILABLE", "Microphone permission was not granted. Typed questions still work.") });
        return;
      }

      setState((current) => ({ ...current, status: "connecting" }));
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(`${protocol}//${window.location.host}/api/voice?language=${language}`);
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;

      const fail = (error: PipelineError) => {
        void releaseAudio();
        setState((current) => ({ ...current, status: "error", error }));
      };

      socket.addEventListener("open", () => {
        socket.send(JSON.stringify({ type: "start", language, sampleRate: 16_000 }));
      });
      socket.addEventListener("message", (message) => {
        try {
          const event = pipelineEventSchema.parse(JSON.parse(String(message.data)));
          if (event.type === "session.ready") {
            void (async () => {
              const context = new AudioContext();
              await context.audioWorklet.addModule(workletUrl);
              const source = context.createMediaStreamSource(stream);
              const worklet = new AudioWorkletNode(context, "ragsetu-pcm16");
              const mute = context.createGain();
              mute.gain.value = 0;
              source.connect(worklet).connect(mute).connect(context.destination);
              audioRef.current = { context, stream, source, worklet, mute };
              worklet.port.onmessage = (audioMessage: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
                if (socket.readyState === WebSocket.OPEN) socket.send(audioMessage.data.pcm);
                setState((current) => ({ ...current, audioLevel: Math.min(1, audioMessage.data.rms * 8) }));
              };
              recordingStartedRef.current = performance.now();
              timerRef.current = window.setInterval(() => {
                const seconds = (performance.now() - recordingStartedRef.current) / 1_000;
                setState((current) => ({ ...current, recordingSeconds: seconds }));
                if (seconds >= 12) stopVoiceRef.current();
              }, 100);
              setState((current) => ({ ...current, status: "recording" }));
            })().catch(() => fail(localError("MIC_UNAVAILABLE", "The browser could not start the audio processor.")));
          } else if (event.type === "transcript.partial") {
            setState((current) => ({ ...current, transcript: event.transcript }));
          } else if (event.type === "transcript.final") {
            setState((current) => ({ ...current, transcript: event.transcript, status: "safety" }));
          } else if (event.type === "stage.started") {
            setState((current) => ({ ...current, status: event.stage }));
          } else if (event.type === "stage.completed") {
            setState((current) => ({
              ...current,
              timings: [
                ...current.timings.filter((timing) => timing.stage !== event.stage),
                { stage: event.stage, startedAtMs: event.atMs - event.durationMs, durationMs: event.durationMs, status: "completed" },
              ],
            }));
          } else if (event.type === "evidence.ready") {
            setState((current) => ({ ...current, citations: event.citations }));
          } else if (event.type === "answer.final") {
            setState((current) => ({
              ...current,
              status: "complete",
              answer: event.answer,
              citations: event.answer.citations,
              timings: event.answer.timings,
            }));
          } else if (event.type === "pipeline.error") fail(event.error);
        } catch {
          fail(localError("INTERNAL", "The server returned an invalid pipeline event."));
        }
      });
      socket.addEventListener("error", () => fail(localError("STT_UNAVAILABLE", "The voice connection could not be opened.")));
    },
    [cancel, releaseAudio],
  );

  const askText = useCallback(
    async (query: string, language: Language) => {
      cancel();
      setState({ ...initialState, status: language === "en-IN" ? "safety" : "translate", transcript: query });
      try {
        const response = await fetch("/api/query", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query, language }),
        });
        const body: unknown = await response.json();
        if (!response.ok) throw pipelineErrorSchema.parse(body);
        const answer = answerEnvelopeSchema.parse(body);
        setState({
          ...initialState,
          status: "complete",
          transcript: query,
          answer,
          citations: answer.citations,
          timings: answer.timings,
        });
      } catch (error) {
        const parsed = pipelineErrorSchema.safeParse(error);
        setState((current) => ({
          ...current,
          status: "error",
          error: parsed.success ? parsed.data : localError("INTERNAL", "The question could not be completed."),
        }));
      }
    },
    [cancel],
  );

  return { ...state, askText, startVoice, stopVoice, cancel, reset: cancel };
}

