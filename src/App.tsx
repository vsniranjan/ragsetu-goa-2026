import {
  ArrowUp,
  CaretDown,
  Check,
  Database,
  Gauge,
  GitBranch,
  Microphone,
  Moon,
  ShieldCheck,
  Stop,
  Sun,
  Timer,
  Warning,
  X,
} from "@phosphor-icons/react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  benchmarkSummarySchema,
  type BenchmarkSummary,
  type Citation,
  type Language,
  type StageName,
} from "../shared/contracts";
import { useRagSession, type SessionStatus } from "./hooks/useRagSession";

const languages: { value: Language; short: string; label: string }[] = [
  { value: "en-IN", short: "EN", label: "English" },
  { value: "hi-IN", short: "हिं", label: "हिन्दी" },
  { value: "ml-IN", short: "മ", label: "മലയാളം" },
];

const stageOrder: StageName[] = ["stt", "translate", "safety", "retrieve", "generate", "ground"];
const stageLabels: Record<StageName, string> = {
  stt: "Speech to text",
  translate: "English pivot",
  safety: "Safety gate",
  retrieve: "Hybrid retrieval",
  generate: "Answer generation",
  ground: "Citation check",
};

const statusCopy: Record<SessionStatus, string> = {
  idle: "Ready for a question",
  "requesting-mic": "Waiting for microphone permission",
  connecting: "Opening a private speech session",
  recording: "Listening now",
  transcribing: "Finalizing the transcript",
  stt: "Transcribing speech",
  translate: "Translating to the retrieval language",
  safety: "Checking the request",
  retrieve: "Searching the indexed corpus",
  generate: "Writing from retrieved evidence",
  ground: "Verifying every citation",
  complete: "Pipeline complete",
  error: "Pipeline stopped",
};

interface Health {
  status: "ready" | "configuration-required" | "unreachable";
  configured?: { sarvam: boolean; groq: boolean; qdrant: boolean };
  corpusVersion?: string;
}

function useTheme() {
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = localStorage.getItem("ragsetu-theme");
    return saved === "dark" ? "dark" : "light";
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("ragsetu-theme", theme);
  }, [theme]);
  return { theme, toggle: () => setTheme((current) => (current === "light" ? "dark" : "light")) };
}

function formatMs(value: number): string {
  return value < 1_000 ? `${Math.round(value)} ms` : `${(value / 1_000).toFixed(2)} s`;
}

function Waveform({ level, active }: { level: number; active: boolean }) {
  return (
    <div className="waveform" aria-hidden="true">
      {Array.from({ length: 17 }, (_, index) => {
        const shape = 0.35 + Math.sin((index / 16) * Math.PI) * 0.65;
        const height = active ? 8 + level * shape * 34 : 5 + shape * 4;
        return <span key={index} style={{ height }} />;
      })}
    </div>
  );
}

function SourceRow({ citation }: { citation: Citation }) {
  const nativeSource = citation.language !== "en-IN";
  return (
    <article className="source-row" id={`source-${citation.id}`}>
      <header className="source-meta">
        <span className="source-id">{citation.id}</span>
        <span>MSMARCO-XI validation</span>
        <span>row {citation.sourceRowId}</span>
        <span>passage {citation.passageIndex + 1}</span>
        <span className="score">RRF {citation.score.toFixed(4)}</span>
      </header>
      <p>{citation.text}</p>
      {nativeSource && (
        <details className="english-source">
          <summary>
            View English original <CaretDown size={14} aria-hidden="true" />
          </summary>
          <p>{citation.englishText}</p>
        </details>
      )}
    </article>
  );
}

function TraceRail({
  status,
  timings,
  totalMs,
  benchmark,
}: {
  status: SessionStatus;
  timings: ReturnType<typeof useRagSession>["timings"];
  totalMs: number | null;
  benchmark: BenchmarkSummary | null;
}) {
  const timingMap = new Map(timings.map((timing) => [timing.stage, timing]));
  const activeStage = stageOrder.includes(status as StageName) ? (status as StageName) : null;
  return (
    <aside className="trace-rail" aria-label="Pipeline trace">
      <section className="trace-section">
        <div className="rail-heading">
          <div>
            <h2>Pipeline trace</h2>
            <p>Measured in this request</p>
          </div>
          {totalMs !== null && <span className="total-time">{formatMs(totalMs)}</span>}
        </div>
        <ol className="stage-list">
          {stageOrder.map((stage) => {
            const timing = timingMap.get(stage);
            const skipped = stage === "translate" && !timing && status === "complete";
            return (
              <li key={stage} className={activeStage === stage ? "active" : timing ? "done" : skipped ? "skipped" : "waiting"}>
                <span className="stage-marker">{timing ? <Check size={12} weight="bold" /> : <span />}</span>
                <span className="stage-name">{stageLabels[stage]}</span>
                <span className="stage-time">{timing ? formatMs(timing.durationMs) : skipped ? "not needed" : activeStage === stage ? "live" : "waiting"}</span>
              </li>
            );
          })}
        </ol>
      </section>

      <section className="trace-section benchmark-section">
        <div className="rail-heading">
          <div>
            <h2>Latency benchmark</h2>
            <p>{benchmark ? `${benchmark.sampleCount} measured queries` : "Awaiting a verified run"}</p>
          </div>
          <Gauge size={19} aria-hidden="true" />
        </div>
        {benchmark ? (
          <dl className="benchmark-values">
            {(["p50", "p70", "p100"] as const).map((percentile) => (
              <div key={percentile}>
                <dt>{percentile.toUpperCase()}</dt>
                <dd>{formatMs(benchmark.metrics.commitToFinal[percentile])}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="benchmark-empty">No numbers are shown until the real 45-query harness has completed.</p>
        )}
      </section>

      <section className="trace-section corpus-note">
        <Database size={18} aria-hidden="true" />
        <div>
          <h2>Retrieval corpus</h2>
          <p>English dense + BM25 index with Hindi and Malayalam source passages.</p>
        </div>
      </section>
    </aside>
  );
}

export function App() {
  const { theme, toggle } = useTheme();
  const [language, setLanguage] = useState<Language>("en-IN");
  const [query, setQuery] = useState("");
  const [health, setHealth] = useState<Health>({ status: "unreachable" });
  const [benchmark, setBenchmark] = useState<BenchmarkSummary | null>(null);
  const session = useRagSession();
  const busy = !["idle", "complete", "error"].includes(session.status);

  useEffect(() => {
    void fetch("/api/health")
      .then(async (response) => ({ ...(await response.json()), status: response.ok ? "ready" : "configuration-required" }) as Health)
      .then(setHealth)
      .catch(() => setHealth({ status: "unreachable" }));
    void fetch("/api/benchmarks/latest")
      .then(async (response) => (response.ok ? benchmarkSummarySchema.parse(await response.json()) : null))
      .then(setBenchmark)
      .catch(() => setBenchmark(null));
  }, []);

  const activeLanguage = languages.find((item) => item.value === language)!;
  const resultTitle = useMemo(() => {
    if (!session.answer) return "Answer and evidence will appear here";
    if (session.answer.disposition === "answer") return "Grounded answer";
    if (session.answer.disposition === "refuse") return "Request declined";
    return "Insufficient evidence";
  }, [session.answer]);

  function submitText(event: FormEvent) {
    event.preventDefault();
    const trimmed = query.trim();
    if (trimmed.length >= 2) void session.askText(trimmed, language);
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a href="#workspace" className="brand" aria-label="RAGSetu home">
          <span className="brand-mark" aria-hidden="true"><GitBranch size={19} weight="bold" /></span>
          <span>RAGSetu</span>
        </a>
        <div className="topbar-context">
          <span className="dataset-label"><Database size={14} /> MSMARCO-XI</span>
          <span className={`health ${health.status}`}>
            <span aria-hidden="true" />
            {health.status === "ready" ? "Providers ready" : health.status === "configuration-required" ? "Setup required" : "API unavailable"}
          </span>
        </div>
        <div className="topbar-actions">
          <div className="language-switcher" aria-label="Question language">
            {languages.map((item) => (
              <button
                key={item.value}
                type="button"
                aria-pressed={language === item.value}
                title={item.label}
                onClick={() => setLanguage(item.value)}
                disabled={busy}
              >
                {item.short}
              </button>
            ))}
          </div>
          <button className="icon-button" type="button" onClick={toggle} aria-label={`Use ${theme === "light" ? "dark" : "light"} theme`}>
            {theme === "light" ? <Moon size={18} /> : <Sun size={18} />}
          </button>
        </div>
      </header>

      <div className="layout">
        <main id="workspace" className="workspace">
          <section className="ask-section" aria-labelledby="ask-title">
            <div className="intro">
              <div>
                <p className="language-context">Asking in {activeLanguage.label}</p>
                <h1 id="ask-title">Ask in your language.<br />See the evidence.</h1>
              </div>
              <p className="intro-copy">Your speech becomes an English retrieval query, then the answer returns in the language you selected. Every claim must survive a citation check.</p>
            </div>

            <div className={`voice-control ${session.status === "recording" ? "is-recording" : ""}`}>
              <Waveform level={session.audioLevel} active={session.status === "recording"} />
              <button
                type="button"
                className="mic-button"
                onClick={() => session.status === "recording" ? session.stopVoice() : void session.startVoice(language)}
                disabled={busy && session.status !== "recording"}
                aria-label={session.status === "recording" ? "Stop recording and ask" : `Start recording in ${activeLanguage.label}`}
              >
                {session.status === "recording" ? <Stop size={28} weight="fill" /> : <Microphone size={30} weight="fill" />}
              </button>
              <div className="voice-status" aria-live="polite">
                <strong>{statusCopy[session.status]}</strong>
                <span>{session.status === "recording" ? `${session.recordingSeconds.toFixed(1)} / 12.0 seconds` : "Audio is processed live and never stored"}</span>
              </div>
              {busy && session.status !== "recording" && (
                <button type="button" className="cancel-button" onClick={session.cancel}><X size={15} /> Cancel</button>
              )}
            </div>

            <form className="text-query" onSubmit={submitText}>
              <label htmlFor="query">Or type the question</label>
              <div className="query-field">
                <textarea
                  id="query"
                  value={query}
                  maxLength={500}
                  rows={2}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={`Type in ${activeLanguage.label}`}
                  disabled={busy}
                />
                <button type="submit" disabled={busy || query.trim().length < 2} aria-label="Ask typed question">
                  <ArrowUp size={18} weight="bold" />
                </button>
              </div>
              <span className="character-count">{query.length}/500</span>
            </form>
          </section>

          {(session.transcript || session.error) && (
            <section className={`request-strip ${session.error ? "has-error" : ""}`} aria-live="polite">
              {session.error ? <Warning size={18} weight="fill" /> : <ShieldCheck size={18} weight="fill" />}
              <div>
                <strong>{session.error ? session.error.code.replaceAll("_", " ") : "Normalized request"}</strong>
                <p>{session.error?.message ?? session.transcript}</p>
              </div>
            </section>
          )}

          <section className="answer-section" aria-labelledby="answer-title">
            <div className="section-heading">
              <div>
                <h2 id="answer-title">{resultTitle}</h2>
                <p>{session.answer ? `Corpus ${session.answer.corpusVersion}` : "No generated content is displayed without retrieved context."}</p>
              </div>
              {session.answer && <span className={`disposition ${session.answer.disposition}`}>{session.answer.disposition.replace("_", " ")}</span>}
            </div>

            {!session.answer && session.citations.length === 0 && !session.error && (
              <div className="empty-answer">
                <div className="empty-symbol" aria-hidden="true"><ShieldCheck size={24} /></div>
                <p>Record or type a question to run speech recognition, hybrid retrieval, safety checks, generation, and citation verification.</p>
              </div>
            )}

            {session.answer && (
              <div className="answer-content">
                <p className="answer-text">{session.answer.answer ?? session.answer.reason}</p>
                {session.answer.claims.length > 0 && (
                  <div className="claims">
                    <h3>Verified claims</h3>
                    <ul>
                      {session.answer.claims.map((claim, index) => (
                        <li key={`${claim.text}-${index}`}>
                          <span>{claim.text}</span>
                          <span className="claim-links">
                            {claim.citationIds.map((id) => <a key={id} href={`#source-${id}`}>{id}</a>)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </section>

          {session.citations.length > 0 && (
            <section className="sources-section" aria-labelledby="sources-title">
              <div className="section-heading">
                <div>
                  <h2 id="sources-title">Retrieved evidence</h2>
                  <p>{session.citations.length} parent passages after hybrid fusion and deduplication</p>
                </div>
                <span className="hybrid-label"><GitBranch size={14} /> Dense + BM25</span>
              </div>
              <div className="source-list">
                {session.citations.map((citation) => <SourceRow key={citation.id} citation={citation} />)}
              </div>
            </section>
          )}

          <details className="mobile-trace">
            <summary><Timer size={17} /> View pipeline trace <CaretDown size={14} /></summary>
            <TraceRail status={session.status} timings={session.timings} totalMs={session.answer?.totalMs ?? null} benchmark={benchmark} />
          </details>
        </main>
        <TraceRail status={session.status} timings={session.timings} totalMs={session.answer?.totalMs ?? null} benchmark={benchmark} />
      </div>
    </div>
  );
}

