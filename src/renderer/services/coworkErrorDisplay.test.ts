import { expect, test } from 'vitest';

import { resolveFriendlyCoworkErrorText } from './coworkErrorDisplay';
import { i18nService } from './i18n';

test('prefers upstream 429 detail over stale insufficient balance copy', () => {
  expect(resolveFriendlyCoworkErrorText({
    content: 'coworkErrorInsufficientBalance',
    error: '当前余额不足，请企业管理员充值后继续使用',
    errorDetail: {
      httpCode: '429',
      providerErrorType: 'rate_limit_error',
      rawErrorPreview: '429 Too Many Requests',
    },
  })).toBe('访问流量太密集啦，短暂等待后重试，或者切换其他模型');
});

test('keeps genuine insufficient balance copy when no rate-limit evidence exists', () => {
  expect(resolveFriendlyCoworkErrorText({
    content: 'coworkErrorInsufficientBalance',
    errorDetail: {
      httpCode: '402',
      rawErrorPreview: 'insufficient_balance',
    },
  })).toBe('当前余额不足，请企业管理员充值后继续使用');
});

test('does not turn capacity errors with stale rate-limit metadata into 429 copy', () => {
  expect(resolveFriendlyCoworkErrorText({
    content: 'coworkErrorInsufficientBalance',
    errorDetail: {
      failoverReason: 'rate_limit',
      providerRuntimeFailureKind: 'rate_limit',
      rawErrorPreview: '<503> Too many requests due to system capacity limits.',
    },
  })).toBe('当前余额不足，请企业管理员充值后继续使用');
});

test('does not let a rate-limit wrapper hide a 403 balance rejection', () => {
  expect(resolveFriendlyCoworkErrorText({
    content: 'coworkErrorRateLimit',
    error: 'API rate limit reached. Please try again later.',
    errorDetail: {
      httpCode: '403',
      rawErrorMessage: 'API rate limit reached. Please try again later.',
      rawErrorPreview: '403 用户额度不足，剩余额度：￥0.000000',
    },
  })).toBe(i18nService.t('coworkErrorEnterpriseInsufficientBalance'));
});

test('translates rate-limit keys normally', () => {
  expect(resolveFriendlyCoworkErrorText({
    content: 'coworkErrorRateLimit',
  })).toBe(i18nService.t('coworkErrorRateLimit'));
});

// The provider name in this verdict is Chinese ("企业AI工作台/..."), so the
// localized-copy short-circuit used to hand the raw English template straight to
// the user. The classify rule must win before that check — and the wording must
// match the model selector's inline hint, not the permission-denied copy.
test('translates the engine model-not-allowed verdict with the selector wording', () => {
  expect(resolveFriendlyCoworkErrorText({
    error: 'model not allowed: 企业AI工作台/qwen3.6-flash',
    localizeUnclassified: true,
  })).toBe(i18nService.t('agentModelInvalidHint'));
});
