import { expect, test } from 'vitest';

import { CoworkErrorI18nKey } from '../../common/coworkErrorClassify';
import { resolveFriendlyCoworkErrorText } from './coworkErrorDisplay';
import { i18nService } from './i18n';

test.each([
  CoworkErrorI18nKey.InsufficientBalance,
  CoworkErrorI18nKey.EnterpriseInsufficientBalance,
  CoworkErrorI18nKey.EnterpriseInsufficientCredit,
  CoworkErrorI18nKey.QuotaExhausted,
  CoworkErrorI18nKey.FreeQuotaExhausted,
])('uses enterprise credit copy only for postpaid users with %s', content => {
  expect(resolveFriendlyCoworkErrorText({ content, isPostpaid: true }))
    .toBe('您的企业使用授信额度不足，请联系商务人员');
  expect(resolveFriendlyCoworkErrorText({ content, isPostpaid: false }))
    .toBe('当前余额不足，请企业管理员充值后继续使用');
  expect(resolveFriendlyCoworkErrorText({ content }))
    .toBe('当前余额不足，请企业管理员充值后继续使用');
});

test('uses credit copy for genuine postpaid balance failures hidden by a rate-limit wrapper', () => {
  expect(resolveFriendlyCoworkErrorText({
    content: CoworkErrorI18nKey.RateLimit,
    error: 'API rate limit reached. Please try again later.',
    errorDetail: { httpCode: '403', rawErrorPreview: '403 用户额度不足，剩余额度：￥0.000000' },
    isPostpaid: true,
  })).toBe(i18nService.t('coworkErrorEnterpriseInsufficientCredit'));
});

test('does not relabel postpaid rate limiting as an enterprise credit failure', () => {
  expect(resolveFriendlyCoworkErrorText({
    content: CoworkErrorI18nKey.InsufficientBalance,
    errorDetail: { httpCode: '429', rawErrorPreview: '429 Too Many Requests' },
    isPostpaid: true,
  })).toBe(i18nService.t(CoworkErrorI18nKey.RateLimit));
});

test.each([
  CoworkErrorI18nKey.ModelUnavailable,
  CoworkErrorI18nKey.InsufficientBalanceForModelCost,
  CoworkErrorI18nKey.ModelRequestFailed,
])('does not change other postpaid model failures: %s', content => {
  expect(resolveFriendlyCoworkErrorText({ content, isPostpaid: true }))
    .toBe(resolveFriendlyCoworkErrorText({ content, isPostpaid: false }));
});

test.each(['zh', 'en'] as const)('recognizes localized postpaid errors when redisplaying %s history', language => {
  const previousLanguage = i18nService.getLanguage();
  try {
    i18nService.setLanguage(language, { persist: false });
    const text = resolveFriendlyCoworkErrorText({
      content: CoworkErrorI18nKey.InsufficientBalance,
      isPostpaid: true,
    });
    expect(resolveFriendlyCoworkErrorText({ error: text, isPostpaid: true, localizeUnclassified: true }))
      .toBe(text);
  } finally {
    i18nService.setLanguage(previousLanguage, { persist: false });
  }
});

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

// 2026-10-19 现场（auto 模式跑 kimi-k2.5）：content 与文案都已经是「余额不足」，但
// errorDetail 里带着上游原文，**而 httpCode 是缺失的**（引擎没落这个字段）。
// 上面那条 429 测试靠 httpCode==='429' 兜住，这条走的是纯文本通路 —— 上游那句
// `You exceeded your current quota, please check your plan and billing details` 必须
// 自己能被判成限流，否则 hasBalanceEvidence 的「没有 httpCode 就算余额证据」分支会
// 抢先 return，把一条 429 说成「请企业管理员充值」（现场企业算力余额 34,166.53）。
test('recovers the upstream 429 from the raw text even when httpCode is missing', () => {
  expect(resolveFriendlyCoworkErrorText({
    content: 'coworkErrorInsufficientBalance',
    error: '当前余额不足，请企业管理员充值后继续使用',
    errorDetail: {
      rawErrorMessage: '⚠ You exceeded your current quota, please check your plan and billing details.',
    },
  })).toBe(i18nService.t('coworkErrorRateLimit'));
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
