import { describe, expect, test, vi } from 'vitest';

import { DistillationErrorCode } from '../../../shared/agentDistillation/contracts';
import { DistillationError } from '../errors';
import type { GenerateText } from '../generation';
import { runPrompt } from './model';

describe('asynchronous prompt validation', () => {
  test('feeds an asynchronous validation error into the next bounded repair request', async () => {
    const generate = vi.fn<GenerateText>().mockResolvedValueOnce('missing').mockResolvedValueOnce('complete');
    const result = await runPrompt({ generate, signal: new AbortController().signal, prompt: 'test', variables: {}, validate: async output => {
      if (output === 'missing') throw new Error('Missing refund prohibition');
      return output;
    } });
    expect(result).toBe('complete');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(JSON.parse(generate.mock.calls[1][0].input).correction).toMatchObject({ errors: 'Missing refund prohibition', previousOutput: 'missing' });
  });

  test.each([DistillationErrorCode.Timeout, DistillationErrorCode.Cancelled, DistillationErrorCode.ModelUnavailable, DistillationErrorCode.AccountChanged])('does not turn %s into an output repair', async code => {
    const generate = vi.fn<GenerateText>().mockResolvedValue('candidate');
    await expect(runPrompt({ generate, signal: new AbortController().signal, prompt: 'test', variables: {}, validate: async () => {
      throw new DistillationError(code);
    } })).rejects.toMatchObject({ code });
    expect(generate).toHaveBeenCalledOnce();
  });

  test('respects terminal validation failures and cancellation while awaiting validation', async () => {
    const generate = vi.fn<GenerateText>().mockResolvedValue('candidate');
    await expect(runPrompt({ generate, signal: new AbortController().signal, prompt: 'test', variables: {}, shouldRepair: () => false,
      validate: async () => { throw new Error('Review failed'); } })).rejects.toThrow('Review failed');
    expect(generate).toHaveBeenCalledOnce();
    const controller = new AbortController();
    await expect(runPrompt({ generate, signal: controller.signal, prompt: 'test', variables: {}, validate: async () => {
      controller.abort();
      throw new Error('aborted');
    } })).rejects.toMatchObject({ code: DistillationErrorCode.Cancelled });
    expect(generate).toHaveBeenCalledTimes(2);
  });
});
