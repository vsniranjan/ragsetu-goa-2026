import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import type { Env } from "./env";

const quotaRequestSchema = z.object({ day: z.string(), limit: z.number().int().positive() }).strict();

export interface QuotaResult {
  allowed: boolean;
  used: number;
  remaining: number;
}

export class QuotaDurableObject extends DurableObject<Env> {
  async consume(day: string, limit: number): Promise<QuotaResult> {
    const input = quotaRequestSchema.parse({ day, limit });
    const key = `voice:${input.day}`;
    return this.ctx.storage.transaction(async (transaction) => {
      const used = (await transaction.get<number>(key)) ?? 0;
      if (used >= input.limit) return { allowed: false, used, remaining: 0 };
      const next = used + 1;
      await transaction.put(key, next);
      return { allowed: true, used: next, remaining: Math.max(0, input.limit - next) };
    });
  }
}
