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
const MAX_TYPED_BODY_BYTES = 4_096;

async function readBoundedJson(request: Request): Promise<unknown> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_TYPED_BODY_BYTES) {
    throw new AppError("BAD_INPUT", "The request body is too large.", { status: 413 });
  }
  if (!request.body) throw new AppError("BAD_INPUT", "A JSON request body is required.", { status: 400 });

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_TYPED_BODY_BYTES) {
      await reader.cancel("body limit exceeded");
      throw new AppError("BAD_INPUT", "The request body is too large.", { status: 413 });
    }
    chunks.push(value);
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw new AppError("BAD_INPUT", "The request body is not valid JSON.", { status: 400 });
  }
}

async function hasBenchmarkAccess(authorization: string | undefined, expected: string): Promise<boolean> {
  const prefix = "Bearer ";
  const provided = authorization?.startsWith(prefix) ? authorization.slice(prefix.length) : "";
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  // The runtime API is present in the current Workers types, but TypeScript's WebWorker lib omits it.
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual(left: ArrayBuffer, right: ArrayBuffer): boolean;
  };
  return subtle.timingSafeEqual(providedHash, expectedHash);
}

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
    return new Response(response.body, response);
  } catch (error) {
    console.warn(JSON.stringify({ event: "benchmark.asset_unavailable", error: error instanceof Error ? error.message : String(error) }));
    return context.json({ status: "not-measured", message: "No verified benchmark artifact has been published yet." }, 404);
  }
});

app.post("/api/query", async (context) => {
  const ip = context.req.header("CF-Connecting-IP") ?? "local";
  const rate = await context.env.QUERY_RATE_LIMITER.limit({ key: ip });
  if (!rate.success) throw new AppError("RATE_LIMITED", "Too many questions. Please wait a minute and try again.", { status: 429 });
  const input = queryInputSchema.parse(await readBoundedJson(context.req.raw));
  return context.json(await runPipeline(input, context.env));
});

app.get("/api/voice", async (context) => {
  if (context.req.header("Upgrade")?.toLowerCase() !== "websocket") {
    throw new AppError("BAD_INPUT", "This endpoint requires a WebSocket upgrade.", { status: 426 });
  }
  const benchmarkAuthorized = await hasBenchmarkAccess(
    context.req.header("Authorization"),
    context.env.BENCHMARK_TOKEN,
  );
  const ip = context.req.header("CF-Connecting-IP") ?? "local";
  if (!benchmarkAuthorized) {
    const rate = await context.env.VOICE_RATE_LIMITER.limit({ key: ip });
    if (!rate.success) throw new AppError("RATE_LIMITED", "Too many voice sessions. Please wait a minute and try again.", { status: 429 });
  }

  if (!benchmarkAuthorized) {
    const quota = context.env.QUOTA.getByName("public-voice");
    const quotaResult = await quota.consume(
      new Date().toISOString().slice(0, 10),
      Number.parseInt(context.env.VOICE_DAILY_LIMIT, 10),
    );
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
