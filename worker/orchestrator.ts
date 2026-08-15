import type {
  AnswerEnvelope,
  Language,
  PipelineEvent,
  PipelineEventPayload,
  QueryInput,
  StageName,
  StageTiming,
} from "../shared/contracts";
import { validateGrounding } from "../shared/grounding";
import { AppError } from "./errors";
import type { PipelineEnv } from "./env";
import { classifySafety, generateAnswer, translateToEnglish } from "./providers/groq";
import { retrieveEvidence } from "./providers/qdrant";

export interface PipelineTools {
  translate: typeof translateToEnglish;
  safety: typeof classifySafety;
  retrieve: typeof retrieveEvidence;
  generate: typeof generateAnswer;
}

const defaultTools: PipelineTools = {
  translate: translateToEnglish,
  safety: classifySafety,
  retrieve: retrieveEvidence,
  generate: generateAnswer,
};

export type EventSink = (event: PipelineEvent) => void;

const messages: Record<Language, { unsafe: string; noContext: string; grounding: string }> = {
  "en-IN": {
    unsafe: "I cannot help with that request.",
    noContext: "The indexed corpus does not contain enough evidence to answer this question.",
    grounding: "The draft answer could not be verified against its cited passages.",
  },
  "hi-IN": {
    unsafe: "मैं इस अनुरोध में सहायता नहीं कर सकता।",
    noContext: "इस प्रश्न का उत्तर देने के लिए इंडेक्स किए गए कॉर्पस में पर्याप्त प्रमाण नहीं है।",
    grounding: "मसौदा उत्तर को उसके उद्धृत अंशों से सत्यापित नहीं किया जा सका।",
  },
  "ml-IN": {
    unsafe: "ഈ അഭ്യർത്ഥനയിൽ എനിക്ക് സഹായിക്കാൻ കഴിയില്ല.",
    noContext: "ഈ ചോദ്യത്തിന് ഉത്തരം നൽകാൻ ഇൻഡക്സ് ചെയ്ത കോർപ്പസിൽ മതിയായ തെളിവില്ല.",
    grounding: "കരട് ഉത്തരം ഉദ്ധരിച്ച ഭാഗങ്ങളുമായി പരിശോധിക്കാൻ കഴിഞ്ഞില്ല.",
  },
};

export interface RunOptions {
  requestId?: string;
  startedAt?: number;
  normalizedQuery?: string;
  emit?: EventSink;
  onNormalizedQuery?: (normalizedQuery: string) => void;
  tools?: Partial<PipelineTools>;
  initialTimings?: StageTiming[];
}

export async function runPipeline(
  input: QueryInput,
  env: PipelineEnv,
  options: RunOptions = {},
): Promise<AnswerEnvelope> {
  const requestId = options.requestId ?? crypto.randomUUID();
  const tools = { ...defaultTools, ...options.tools };
  const started = options.startedAt ?? performance.now();
  const timings: StageTiming[] = [...(options.initialTimings ?? [])];
  const emit = (event: PipelineEventPayload) => {
    options.emit?.({ ...event, requestId, atMs: performance.now() - started } as PipelineEvent);
  };

  async function stage<T>(name: StageName, operation: () => Promise<T>): Promise<T> {
    const stageStarted = performance.now();
    emit({ type: "stage.started", stage: name });
    try {
      const result = await operation();
      const durationMs = performance.now() - stageStarted;
      timings.push({ stage: name, startedAtMs: stageStarted - started, durationMs, status: "completed" });
      emit({ type: "stage.completed", stage: name, durationMs });
      return result;
    } catch (error) {
      timings.push({
        stage: name,
        startedAtMs: stageStarted - started,
        durationMs: performance.now() - stageStarted,
        status: "failed",
      });
      throw error;
    }
  }

  let normalizedQuery: string;
  if (options.normalizedQuery) normalizedQuery = options.normalizedQuery;
  else if (input.language === "en-IN") normalizedQuery = input.query;
  else {
    const sourceLanguage = input.language;
    normalizedQuery = await stage("translate", () => tools.translate(input.query, sourceLanguage, env));
  }
  options.onNormalizedQuery?.(normalizedQuery);

  const [safety, citations] = await Promise.all([
    stage("safety", () => tools.safety(normalizedQuery, env)),
    stage("retrieve", () => tools.retrieve(normalizedQuery, input.language, env)),
  ]);

  if (!safety.safe) {
    return terminal("refuse", null, messages[input.language].unsafe, []);
  }
  if (citations.length === 0) {
    return terminal("insufficient_context", null, messages[input.language].noContext, []);
  }

  emit({ type: "evidence.ready", citations });
  const generated = await stage("generate", () =>
    tools.generate(normalizedQuery, input.language, citations, env),
  );

  if (generated.disposition === "insufficient_context" || !generated.answer) {
    return terminal(
      "insufficient_context",
      null,
      generated.reason ?? messages[input.language].noContext,
      citations,
    );
  }

  const grounding = await stage("ground", async () => validateGrounding(generated.claims, citations));
  if (!grounding.grounded) {
    return terminal("insufficient_context", null, messages[input.language].grounding, citations);
  }
  return terminal("answer", generated.answer, null, citations, generated.claims);

  function terminal(
    disposition: AnswerEnvelope["disposition"],
    answer: string | null,
    reason: string | null,
    citations: AnswerEnvelope["citations"],
    claims: AnswerEnvelope["claims"] = [],
  ): AnswerEnvelope {
    const envelope: AnswerEnvelope = {
      requestId,
      disposition,
      language: input.language,
      normalizedQuery,
      answer,
      reason,
      claims,
      citations,
      timings: [...timings].sort((left, right) => left.startedAtMs - right.startedAtMs),
      totalMs: performance.now() - started,
      corpusVersion: env.CORPUS_VERSION,
    };
    emit({ type: "answer.final", answer: envelope });
    console.log(
      JSON.stringify({
        event: "pipeline.terminal",
        requestId,
        disposition,
        totalMs: envelope.totalMs,
        stages: envelope.timings,
      }),
    );
    return envelope;
  }
}

export function assertVoiceTranscript(query: string): string {
  const normalized = query.trim();
  if (normalized.length < 2) {
    throw new AppError("BAD_INPUT", "No intelligible speech was detected.", {
      stage: "stt",
      status: 400,
    });
  }
  if (normalized.length > 500) {
    throw new AppError("BAD_INPUT", "The transcribed question is too long.", {
      stage: "stt",
      status: 400,
    });
  }
  return normalized;
}
