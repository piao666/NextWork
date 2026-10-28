import { DistillationErrorCode } from '../../shared/agentDistillation/contracts';

export class DistillationError extends Error {
  constructor(public readonly code: DistillationErrorCode, detail?: string) {
    super(detail ?? code);
    this.name = 'DistillationError';
  }
}

export function errorCode(error: unknown): DistillationErrorCode {
  return error instanceof DistillationError ? error.code : DistillationErrorCode.ModelFailed;
}

export function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new DistillationError(DistillationErrorCode.Cancelled);
}
