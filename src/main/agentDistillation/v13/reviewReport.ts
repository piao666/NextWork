import { DistillationErrorCode } from '../../../shared/agentDistillation/contracts';
import { DistillationError, TruncatedModelOutputError } from '../errors';

export function reportFailure(error: unknown): never {
  if (error instanceof DistillationError && !(error instanceof TruncatedModelOutputError) && error.code === DistillationErrorCode.InvalidOutput) {
    throw new DistillationError(DistillationErrorCode.ReviewInvalid, error.message, error);
  }
  throw error;
}
