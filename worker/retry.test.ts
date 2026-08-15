import { describe, expect, it, vi } from "vitest";
import { isTransientProviderError, withRetry } from "./retry";

describe("withRetry", () => {
  it("retries one transient failure and then returns", async () => {
    const operation = vi
      .fn<(signal: AbortSignal, attempt: number) => Promise<string>>()
      .mockRejectedValueOnce(new Error("network failed"))
      .mockResolvedValueOnce("ok");
    await expect(
      withRetry(operation, { attempts: 2, timeoutMs: 500, shouldRetry: () => true }),
    ).resolves.toBe("ok");
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it("does not hide a non-retryable failure", async () => {
    const operation = vi.fn(async () => {
      throw new Error("bad request");
    });
    await expect(
      withRetry(operation, { attempts: 2, timeoutMs: 500, shouldRetry: () => false }),
    ).rejects.toThrow("bad request");
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it("treats provider throttling as transient", () => {
    expect(isTransientProviderError(new Error("Groq HTTP 429"))).toBe(true);
  });
});
