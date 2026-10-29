import { TruncatedModelOutputError } from './errors';

export const ModelOutputLimitReason = {
  OpenAI: 'length',
  Anthropic: 'max_tokens',
  Gemini: 'MAX_TOKENS',
} as const;

export function assertModelResponseComplete(payload: unknown, outputTokenLimit: number, maximumOutputTokens = outputTokenLimit): void {
  if (!payload || typeof payload !== 'object') return;
  const response = payload as Record<string, unknown>;
  const choice: unknown = Array.isArray(response.choices) ? response.choices[0] : undefined;
  const candidate: unknown = Array.isArray(response.candidates) ? response.candidates[0] : undefined;
  const reasons = [
    choice && typeof choice === 'object' && 'finish_reason' in choice ? choice.finish_reason : undefined,
    response.stop_reason,
    candidate && typeof candidate === 'object' && 'finishReason' in candidate ? candidate.finishReason : undefined,
  ];
  const reason = Object.values(ModelOutputLimitReason).find(limitReason => reasons.includes(limitReason));
  if (reason) throw new TruncatedModelOutputError(reason, outputTokenLimit, maximumOutputTokens);
}
