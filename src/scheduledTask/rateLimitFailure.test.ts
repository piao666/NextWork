import { describe, expect, test } from 'vitest';

import { isScheduledTaskRateLimitError } from './rateLimitFailure';

// 判据的两条来路都要锁住：引擎的结构化 lastErrorReason、以及引擎把上游限流当
// user-copy 文本透传时的原文兜底。欠费那条反例是顺序护栏 —— 判据复用的是
// coworkErrorClassify 的规则表，欠费的窄判定必须继续排在 rate-limit 之前。
describe('isScheduledTaskRateLimitError', () => {
  test('recognizes the engine-side structured reason', () => {
    expect(isScheduledTaskRateLimitError('LLM request failed.', 'rate_limit')).toBe(true);
    expect(isScheduledTaskRateLimitError(null, ' rate_limit ')).toBe(true);
  });

  test('recognizes the user-copy TPM text the engine forwards verbatim', () => {
    // 现场原文（2026-10-09 反馈包，模型 lobsterai-server/deepseek-v4-pro-0813）。
    expect(
      isScheduledTaskRateLimitError(
        '⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: '
        + 'lobsterai-server/deepseek-v4-pro-0813',
      ),
    ).toBe(true);
    expect(isScheduledTaskRateLimitError('429 Too Many Requests')).toBe(true);
    expect(isScheduledTaskRateLimitError('rate limit exceeded')).toBe(true);
  });

  test('does not mistake an exhausted balance for a rate limit', () => {
    // 欠费换多少模型、等多久都没用 —— QUOTA_INSUFFICIENT_EVIDENCE_PATTERN 的窄判定
    // 刻意排在 rate-limit 规则之前，这条断言就是那道顺序的护栏。
    expect(isScheduledTaskRateLimitError('用户额度不足, 剩余额度: ¥0.000000')).toBe(false);
    expect(isScheduledTaskRateLimitError('insufficient balance', 'billing')).toBe(false);
  });

  test('leaves other failures alone', () => {
    expect(isScheduledTaskRateLimitError('agent timeout')).toBe(false);
    expect(isScheduledTaskRateLimitError('', 'model_not_found')).toBe(false);
    expect(isScheduledTaskRateLimitError(null, undefined)).toBe(false);
  });
});