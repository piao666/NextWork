import { DistillationErrorCode } from '../../shared/agentDistillation/contracts';

export class DistillationError extends Error {
  constructor(public readonly code: DistillationErrorCode, detail?: string, cause?: unknown) {
    super(detail ?? code, cause === undefined ? undefined : { cause });
    this.name = 'DistillationError';
  }
}

export class TruncatedModelOutputError extends DistillationError {
  constructor(public readonly finishReason: string, public readonly outputTokenLimit: number, public readonly maximumOutputTokens: number) {
    super(DistillationErrorCode.InvalidOutput, `Model output was truncated (finish_reason=${finishReason}, outputTokenLimit=${outputTokenLimit}); partial output cannot be published`);
  }
}

export class InvalidModelJsonError extends DistillationError {
  constructor(detail: string) {
    super(DistillationErrorCode.InvalidOutput, detail);
    this.name = 'InvalidModelJsonError';
  }
}

export class ModelHttpError extends DistillationError {
  constructor(public readonly status: number, public readonly retryAfterMs?: number) {
    super(DistillationErrorCode.ModelFailed, `HTTP ${status}`);
    this.name = 'ModelHttpError';
  }
}

export function errorCode(error: unknown): DistillationErrorCode {
  return error instanceof DistillationError ? error.code : DistillationErrorCode.ModelFailed;
}

export function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new DistillationError(DistillationErrorCode.Cancelled);
}
