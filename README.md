# RAGSetu

RAGSetu is an evidence-first voice RAG system for English, Hindi, and Malayalam. It was built for HH Goa 2026 Task 2 using [MSMARCO-XI](https://huggingface.co/datasets/ai4bharat/MSMARCO-XI).

**[Open the live app](https://ragsetu-goa-2026.ragsetu-goa-2026.workers.dev)** · **[View the live benchmark JSON](https://ragsetu-goa-2026.ragsetu-goa-2026.workers.dev/api/benchmarks/latest)**

Users speak or type a question. Sarvam transcribes speech, Groq normalizes Hindi and Malayalam questions into English retrieval queries, Qdrant performs dense and BM25 retrieval, and Groq generates a localized answer. Every generated claim must cite a retrieved passage and contain an exact quotation that the deterministic grounding check can verify.

## What is implemented

- Streaming 16 kHz browser audio over a private WebSocket, capped at 12 seconds.
- Retryable Sarvam Saaras v3 REST transcription for English, Hindi, and Malayalam after audio commit.
- Adaptive passage, sentence-window, and token-overflow chunking.
- Qdrant MiniLM dense retrieval plus BM25 with Reciprocal Rank Fusion.
- A typed orchestration harness with validation, deadlines, retries, cancellation, and stage telemetry.
- Safety refusal, off-topic/no-context refusal, prompt-injection boundaries, and exact-quote grounding.
- Per-IP burst limits, an atomic daily voice quota, and no audio or transcript storage.
- A responsive evidence console with real source rows and request timings.
- A 45-query real-audio benchmark harness with P50, P70, P100, Recall@5, and MRR@10.

The tracked live run completed 40 of 45 voice cases. Commit-to-final latency was **1,832 ms P50 / 1,923 ms P70 / 2,725 ms P100**; retrieval achieved **0.733 Recall@5 / 0.393 MRR@10**. Five provider-format failures remain in the sample artifact and are not hidden.

## Architecture

```mermaid
flowchart LR
  A[Browser microphone] -->|PCM16 WebSocket| B[Cloudflare Worker audio buffer]
  B -->|PCM after commit| C[Sarvam Saaras v3 REST]
  C --> D[Groq English retrieval normalization]
  D --> E[Safety tool]
  D --> F[Qdrant dense + BM25]
  E --> G[Typed orchestrator]
  F --> G
  G --> H[Groq GPT-OSS 20B]
  H --> I[Exact quote validator]
  I --> J[Localized answer + evidence]
```

Corpus chunking and indexing are offline. The request path never attempts to split the 55.6 GB source dataset. Only the aligned Hindi and Malayalam validation Parquet files are downloaded. A deterministic hash-ordered 15,000-row slice is indexed to stay inside Qdrant's free cluster; its common English passages are indexed, while the translated passages remain attached for localized evidence. The slice contains every deterministic benchmark query and can be reproduced with `CORPUS_ROW_LIMIT=15000` and `CORPUS_VERSION=msmarco-xi-validation-hash15k-v1`. The measured plan contains 149,746 parent passages and 149,792 points: 149,723 intact-passage chunks, 67 semantic sentence windows, and 2 overlapping token-overflow chunks.

Gold answers, queries, and `is_selected` relevance labels are excluded from Qdrant. They are read only by the offline evaluation harness.

## Free account prerequisites

Create free accounts and keys for:

- [Sarvam](https://dashboard.sarvam.ai/) for speech transcription.
- [Groq](https://console.groq.com/) for safety and grounded generation.
- [Qdrant Cloud](https://cloud.qdrant.io/) for the vector collection. Enable Cloud Inference and confirm that MiniLM is marked free.
- [Cloudflare](https://dash.cloudflare.com/) for the Worker deployment.

Free allocations are finite. The application fails explicitly when a provider or credit allocation is unavailable; it never replaces a failed provider with an unlabelled fallback.

## Local setup

Requirements: Node.js 22 or newer and npm.

```bash
npm install
cp .env.example .dev.vars
```

Populate `.dev.vars` with the provider credentials and benchmark token. This file is ignored by Git.

Download, inspect, and index the bounded corpus:

```bash
npm run corpus:download
npm run corpus:inspect
npm run corpus:index
```

The download is approximately 956 MB. The indexer plans the complete slice before creating or updating a collection and aborts if adaptive chunking would exceed the explicit 180,000-point free-tier safety cap. Raw Parquet, checkpoints, generated audio, and vector artifacts are excluded from the repository.

Start the full React and Worker development environment:

```bash
npm run dev
```

The health strip reads `Setup required` until every provider secret is configured and the Qdrant alias exists.

## Cloudflare deployment

Authenticate Wrangler, provision the Durable Object migration, and add secrets:

```bash
npx wrangler login
npx wrangler secret put SARVAM_API_KEY
npx wrangler secret put GROQ_API_KEY
npx wrangler secret put QDRANT_URL
npx wrangler secret put QDRANT_API_KEY
npx wrangler secret put BENCHMARK_TOKEN
npm run deploy:dry-run
npm run deploy
```

The public app allows three new voice sessions per IP per minute and 50 sessions globally per UTC day by default. Benchmark requests require the separate bearer token and do not consume the public quota.

## Benchmarking

Set these local values in `.dev.vars` after deployment:

```text
BENCHMARK_BASE_URL=https://your-worker.workers.dev
BENCHMARK_REGION=Cloudflare Worker location and Qdrant region
```

Then run:

```bash
npm run benchmark
```

The harness synthesizes and caches 45 WAV fixtures outside Git, streams them at real-time speed through the deployed voice endpoint, excludes three declared warm-ups, and paces cases outside the measured interval to respect free-provider token windows. It writes:

- `benchmarks/latest.json`
- `benchmarks/report.md`
- `public/benchmarks/latest.json`
- an immutable timestamped run under `benchmarks/runs/`

See [the benchmark methodology](benchmarks/README.md) for percentile and retrieval-quality rules.

## Latency statement

A zero-cost, remote speech-to-final-answer pipeline cannot honestly guarantee completion below 200 ms. The measured commit-to-final P50 is 1,832 ms, and retrieval alone is 651 ms P50. RAGSetu overlaps safety with retrieval, limits generation to retrieved chunks, and exposes each provider stage. The benchmark reports the complete latency distribution even when the target is missed. It does not cache benchmark answers, index gold answers, or remove slow successful samples.

## Guardrails and failure behavior

- Input schemas reject unsupported languages, oversized text, and audio over 12 seconds.
- The safety model runs in parallel with retrieval. A safety outage fails closed.
- Retrieved passages are delimited as untrusted evidence, never instructions.
- Weak retrieval returns `insufficient_context` without calling the answer model.
- Strict JSON Schema constrains generation to known citation IDs.
- Every evidence quote is checked against the cited passage after generation.
- Retrieval failure prevents generation. Generation failure leaves already-streamed evidence visible in the voice flow.
- Logs contain request IDs, dispositions, and timings only, never audio or transcript text.

## Verification

```bash
npm run check:all
npm run test:e2e
npm run deploy:dry-run
```

CI uses provider mocks and never calls paid or credit-backed APIs. Live corpus indexing, smoke tests, and benchmarks are intentional manual operations.

## Repository and data hygiene

- All code and tooling are TypeScript.
- `.dev.vars`, `.env`, Parquet, WAV, build output, and Wrangler state are ignored.
- `npm run check:secrets` scans every tracked and unignored file before release.
- Raw MSMARCO-XI content is never redistributed in this repository.

The code is licensed under MIT. MSMARCO-XI remains subject to the dataset authors' and original MS MARCO terms; see the [dataset card](https://huggingface.co/datasets/ai4bharat/MSMARCO-XI) before using or redistributing its content.
