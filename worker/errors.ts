import type { ErrorCode, PipelineError, StageName } from "../shared/contracts";

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly stage: StageName | null;
  readonly status: number;

  constructor(
    code: ErrorCode,
    message: string,
    options: { retryable?: boolean; stage?: StageName | null; status?: number } = {},
  ) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.stage = options.stage ?? null;
    this.status = options.status ?? 500;
  }
}

export function toPipelineError(error: unknown, requestId: string): PipelineError {
  if (error instanceof AppError) {
    return {
      requestId,
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      stage: error.stage,
    };
  }
  return {
    requestId,
    code: "INTERNAL",
    message: "The pipeline stopped because of an unexpected internal error.",
    retryable: false,
    stage: null,
  };
}

