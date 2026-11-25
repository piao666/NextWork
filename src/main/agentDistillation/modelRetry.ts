import { setTimeout as delay } from 'node:timers/promises';

import { DistillationErrorCode } from '../../shared/agentDistillation/contracts';
import { checkCancelled, DistillationError, ModelHttpError } from './errors';

const retryDelays = [1000, 3000];
const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);

export function retryAfterMilliseconds(value: string | null, now = Date.now()): number | undefined {
  if (!value?.trim()) return;
  const milliseconds = /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : undefined;
}

export function isTransientModelError(error: unknown): boolean {
  return error instanceof ModelHttpError ? transientStatuses.has(error.status) && (error.retryAfterMs ?? 0) <= 60000
    : error instanceof DistillationError && error.code === DistillationErrorCode.Timeout;
}

export async function retryModelRequest<Result>(request: () => Promise<Result>, signal: AbortSignal,
  assertActive: () => void, onRetry: (attempt: number, delayMs: number) => void): Promise<Result> {
  for (let attempt = 0; ; attempt += 1) {
    checkCancelled(signal);
    assertActive();
    try {
      const result = await request();
      checkCancelled(signal);
      assertActive();
      return result;
    } catch (error) {
      checkCancelled(signal);
      assertActive();
      if (!isTransientModelError(error) || attempt >= retryDelays.length) throw error;
      const delayMs = Math.max(retryDelays[attempt], error instanceof ModelHttpError ? error.retryAfterMs ?? 0 : 0);
      onRetry(attempt + 1, delayMs);
      try {
        await delay(delayMs, undefined, { signal });
      } catch (waitError) {
        checkCancelled(signal);
        throw waitError;
      }
    }
  }
}
