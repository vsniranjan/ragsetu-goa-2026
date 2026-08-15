# Benchmark methodology

The tracked report is created only by `npm run benchmark`; this directory contains no placeholder metrics.

The harness deterministically selects 15 MSMARCO-XI validation query IDs with a labelled relevant passage. It synthesizes one English, Hindi, and Malayalam WAV for every ID, then plays all 45 files through the deployed voice WebSocket at real-time 16 kHz PCM speed. Three additional warm-ups, one per language, are excluded.

Cases start at least 12 seconds apart to stay within the free Groq token window. This idle pacing occurs after a case reaches its terminal event and is excluded from every latency measurement.

Reported latency uses nearest-rank P50, P70, and P100. P100 is the maximum successful terminal latency. Failures remain in the artifact with their terminal time and are never removed from the sample count. The report separates recording-to-final, audio-commit-to-final, transcript-to-final, and provider-stage timings.

Gold `is_selected` labels are used only after retrieval to calculate Recall@5 and MRR@10. Queries, answers, and relevance labels are never stored in the live Qdrant collection.
