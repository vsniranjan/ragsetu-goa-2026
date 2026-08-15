export interface RetryOptions {
  attempts: number;
  timeoutMs: number;
  shouldRetry: (error: unknown) => boolean;
}

export async function withTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("deadline exceeded"), timeoutMs);
  try {
    return await operation(controller.signal);
  } finally {
    clearTimeout(timeout);
  }
}

export async function withRetry<T>(
  operation: (signal: AbortSignal, attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
    try {
      return await withTimeout((signal) => operation(signal, attempt), options.timeoutMs);
    } catch (error) {
      lastError = error;
      if (attempt === options.attempts || !options.shouldRetry(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 60 + Math.floor(Math.random() * 90)));
    }
  }
  throw lastError;
}

export function isTransientProviderError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (!(error instanceof Error)) return false;
  return /network|fetch|timeout|HTTP 5\d\d/u.test(error.message);
}

