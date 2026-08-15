import { z } from "zod";

const quotaRequestSchema = z.object({ day: z.string(), limit: z.number().int().positive() }).strict();

export class QuotaDurableObject {
  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
    const input = quotaRequestSchema.parse(await request.json());
    const key = `voice:${input.day}`;
    const result = await this.state.storage.transaction(async (transaction) => {
      const used = (await transaction.get<number>(key)) ?? 0;
      if (used >= input.limit) return { allowed: false, used, remaining: 0 };
      const next = used + 1;
      await transaction.put(key, next);
      return { allowed: true, used: next, remaining: Math.max(0, input.limit - next) };
    });
    return Response.json(result);
  }
}

