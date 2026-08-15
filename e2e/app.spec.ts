import { expect, test, type Page } from "@playwright/test";

const requestId = "11111111-1111-4111-8111-111111111111";
const citation = {
  id: "S1",
  parentId: "42:0",
  chunkId: "42:0:passage:0",
  sourceRowId: "17",
  passageIndex: 0,
  language: "en-IN",
  text: "Goa is a state on the western coast of India.",
  englishText: "Goa is a state on the western coast of India.",
  englishChunk: "Goa is a state on the western coast of India.",
  score: 0.77,
  strategy: "hybrid",
} as const;

const timings = [
  { stage: "stt", startedAtMs: 0, durationMs: 84, status: "completed" },
  { stage: "safety", startedAtMs: 84, durationMs: 18, status: "completed" },
  { stage: "retrieve", startedAtMs: 84, durationMs: 42, status: "completed" },
  { stage: "generate", startedAtMs: 126, durationMs: 76, status: "completed" },
  { stage: "ground", startedAtMs: 202, durationMs: 2, status: "completed" },
] as const;

const answer = {
  requestId,
  disposition: "answer",
  language: "en-IN",
  normalizedQuery: "Where is Goa?",
  answer: "Goa is on the western coast of India.",
  reason: null,
  claims: [
    {
      text: "Goa is on India's western coast.",
      citationIds: ["S1"],
      evidenceQuote: "western coast of India",
    },
  ],
  citations: [citation],
  timings,
  totalMs: 204,
  corpusVersion: "test-corpus",
} as const;

async function mockHttp(page: Page) {
  await page.route("**/api/health", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "ready", configured: { sarvam: true, groq: true, qdrant: true }, corpusVersion: "test-corpus" }),
    }),
  );
  await page.route("**/api/benchmarks/latest", (route) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ status: "not-measured" }) }));
  await page.route("**/api/query", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer) }));
}

test("typed query exposes the grounded answer, claims, sources, and trace", async ({ page }) => {
  await mockHttp(page);
  await page.goto("/");
  await expect(page.getByText("Providers ready")).toHaveCount(1);
  await page.getByLabel("Or type the question").fill("Where is Goa?");
  await page.getByLabel("Ask typed question").click();
  await expect(page.getByRole("heading", { name: "Grounded answer" })).toBeVisible();
  await expect(page.getByText("Goa is on the western coast of India.")).toBeVisible();
  await expect(page.getByText("MSMARCO-XI validation")).toBeVisible();
  if ((page.viewportSize()?.width ?? 1_000) <= 820) await page.getByText("View pipeline trace").click();
  await expect(page.locator(".total-time:visible").first()).toHaveText("204 ms");
});

test("theme and language controls remain keyboard-operable", async ({ page }) => {
  await mockHttp(page);
  await page.goto("/");
  await page.getByTitle("हिन्दी").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Asking in हिन्दी")).toBeVisible();
  await page.getByLabel("Use dark theme").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("voice flow is driven by WebSocket pipeline events", async ({ page }) => {
  await mockHttp(page);
  await page.addInitScript(({ answerFixture, citationFixture, timingFixture, id }) => {
    class FakeNode {
      connect() { return this; }
      disconnect() {}
    }
    class FakeAudioContext {
      audioWorklet = { addModule: async () => undefined };
      destination = new FakeNode();
      createMediaStreamSource() { return new FakeNode(); }
      createGain() { return Object.assign(new FakeNode(), { gain: { value: 1 } }); }
      async close() {}
    }
    class FakeAudioWorkletNode extends FakeNode {
      port = { onmessage: null };
    }
    class FakeWebSocket extends EventTarget {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 0;
      binaryType = "arraybuffer";
      constructor() {
        super();
        setTimeout(() => {
          this.readyState = FakeWebSocket.OPEN;
          this.dispatchEvent(new Event("open"));
        }, 0);
      }
      send(payload: string | ArrayBuffer) {
        if (typeof payload !== "string") return;
        const control = JSON.parse(payload);
        if (control.type === "start") this.message({ type: "session.ready", requestId: id, atMs: 1 });
        if (control.type === "commit") {
          this.message({ type: "transcript.final", requestId: id, atMs: 84, transcript: "Where is Goa?", normalizedQuery: "Where is Goa?" });
          this.message({ type: "evidence.ready", requestId: id, atMs: 126, citations: [citationFixture] });
          for (const timing of timingFixture.slice(1)) {
            this.message({ type: "stage.completed", requestId: id, atMs: timing.startedAtMs + timing.durationMs, stage: timing.stage, durationMs: timing.durationMs });
          }
          this.message({ type: "answer.final", requestId: id, atMs: 204, answer: answerFixture });
        }
      }
      message(payload: unknown) {
        setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(payload) })), 0);
      }
      close() { this.readyState = FakeWebSocket.CLOSED; this.dispatchEvent(new Event("close")); }
    }
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
    });
    Object.defineProperty(globalThis, "AudioContext", { value: FakeAudioContext });
    Object.defineProperty(globalThis, "AudioWorkletNode", { value: FakeAudioWorkletNode });
    Object.defineProperty(globalThis, "WebSocket", { value: FakeWebSocket });
  }, { answerFixture: answer, citationFixture: citation, timingFixture: timings, id: requestId });
  await page.goto("/");
  await page.getByLabel("Start recording in English").click();
  await expect(page.getByText("Listening now")).toBeVisible();
  await page.getByLabel("Stop recording and ask").click();
  await expect(page.getByRole("heading", { name: "Grounded answer" })).toBeVisible();
  await expect(page.getByText("Goa is on the western coast of India.")).toBeVisible();
});
