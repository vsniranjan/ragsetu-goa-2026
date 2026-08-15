import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { queryInputSchema } from "../shared/contracts";
import type { Env } from "./env";
import { AppError, toPipelineError } from "./errors";
import { runPipeline } from "./orchestrator";
import { QuotaDurableObject } from "./quota";
import { createVoiceSession } from "./voice";

export { QuotaDurableObject };

const app = new Hono<{ Bindings: Env }>();

app.use(
  "*",
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      connectSrc: ["'self'", "https:", "wss:"],
      imgSrc: ["'self'", "data:"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      fontSrc: ["'self'"],
      scriptSrc: ["'self'"],
    },
    permissionsPolicy: { microphone: ["self"] },
    referrerPolicy: "no-referrer",
  }),
);

app.get("/api/health", (context) => {
  const configured = {
    sarvam: Boolean(context.env.SARVAM_API_KEY),
    groq: Boolean(context.env.GROQ_API_KEY),
    qdrant: Boolean(context.env.QDRANT_URL && context.env.QDRANT_API_KEY),
  };
  const ready = Object.values(configured).every(Boolean);
  return context.json({ status: ready ? "ready" : "configuration-required", configured, corpusVersion: context.env.CORPUS_VERSION }, ready ? 200 : 503);
});

app.get("/api/benchmarks/latest", async (context) => {
  try {
    const target = new URL("/benchmarks/latest.json", context.req.url);
    const response = await context.env.ASSETS.fetch(
      new Request(target, { headers: { accept: "application/json" }, mode: "no-cors" }),
    );
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
      return context.json({ status: "not-measured", message: "No verified benchmark artifact has been published yet." }, 404);
    }
    return response;
  } catch {
    return context.json({ status: "not-measured", message: "No verified benchmark artifact has been published yet." }, 404);
  }
});

app.post("/api/query", async (context) => {
  const ip = context.req.header("CF-Connecting-IP") ?? "local";
  const rate = await context.env.QUERY_RATE_LIMITER.limit({ key: ip });
  if (!rate.success) throw new AppError("RATE_LIMITED", "Too many questions. Please wait a minute and try again.", { status: 429 });
  const input = queryInputSchema.parse(await context.req.json());
  return context.json(await runPipeline(input, context.env));
});

app.get("/api/voice", async (context) => {
  if (context.req.header("Upgrade")?.toLowerCase() !== "websocket") {
    throw new AppError("BAD_INPUT", "This endpoint requires a WebSocket upgrade.", { status: 426 });
  }
  const benchmarkAuthorized =
    Boolean(context.env.BENCHMARK_TOKEN) &&
    context.req.header("Authorization") === `Bearer ${context.env.BENCHMARK_TOKEN}`;
  const ip = context.req.header("CF-Connecting-IP") ?? "local";
  if (!benchmarkAuthorized) {
    const rate = await context.env.VOICE_RATE_LIMITER.limit({ key: ip });
    if (!rate.success) throw new AppError("RATE_LIMITED", "Too many voice sessions. Please wait a minute and try again.", { status: 429 });
  }

  if (!benchmarkAuthorized) {
    const quota = context.env.QUOTA.getByName("public-voice");
    const quotaResponse = await quota.fetch("https://quota.internal/consume", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        day: new Date().toISOString().slice(0, 10),
        limit: Number.parseInt(context.env.VOICE_DAILY_LIMIT, 10),
      }),
    });
    const quotaResult = z.object({ allowed: z.boolean() }).passthrough().parse(await quotaResponse.json());
    if (!quotaResult.allowed) throw new AppError("DAILY_QUOTA", "The public voice allowance has been used for today. Typed questions remain available.", { status: 429 });
  }
  return createVoiceSession(context.req.raw, context.env);
});

app.notFound((context) => context.json({ error: "Not found" }, 404));
app.onError((error, context) => {
  const requestId = crypto.randomUUID();
  if (error instanceof z.ZodError) {
    return context.json(
      toPipelineError(new AppError("BAD_INPUT", "The request did not match the required input schema.", { status: 400 }), requestId),
      400,
    );
  }
  const pipelineError = toPipelineError(error, requestId);
  const status = error instanceof AppError ? error.status : 500;
  console.error(JSON.stringify({ event: "request.error", requestId, code: pipelineError.code }));
  return context.json(pipelineError, status as 400 | 401 | 403 | 404 | 413 | 426 | 429 | 500 | 503);
});

export default app;
