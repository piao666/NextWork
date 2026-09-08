import {
  classifyErrorKey,
  CoworkErrorI18nKey,
  isCoworkErrorI18nKey,
} from '../../common/coworkErrorClassify';
import { parseCoworkErrorDetail } from '../../shared/cowork/errorDetail';
import { i18nService } from './i18n';

type FriendlyCoworkErrorInput = {
  content?: string;
  error?: string;
  errorDetail?: unknown;
};

const hasBalanceEvidence = (errorDetail: unknown): boolean => {
  const detail = parseCoworkErrorDetail(errorDetail);
  if (!detail) return false;
  const hasBillingMessage = [
    detail.providerErrorType,
    detail.providerErrorMessagePreview,
    detail.rawErrorPreview,
    detail.rawErrorMessage,
  ].some(candidate => candidate && classifyErrorKey(candidate) === CoworkErrorI18nKey.InsufficientBalance);
  return hasBillingMessage
    && (detail.httpCode?.trim() === '402' || detail.httpCode?.trim() === '403' || !detail.httpCode?.trim());
};

const classifyRateLimitDetail = (errorDetail: unknown): string | null => {
  const detail = parseCoworkErrorDetail(errorDetail);
  if (!detail) return null;

  if (detail.rawErrorPreview && classifyErrorKey(detail.rawErrorPreview) === CoworkErrorI18nKey.ModelOverloaded) {
    return null;
  }

  // A provider wrapper may say "rate limit" even when the preserved upstream
  // response is actually a billing/quota rejection. Never let the wrapper
  // override explicit 402/403 balance evidence.
  if (hasBalanceEvidence(errorDetail)) {
    return null;
  }

  if (detail.httpCode?.trim() === '429') {
    return CoworkErrorI18nKey.RateLimit;
  }

  for (const candidate of [
    detail.providerErrorType,
    detail.providerErrorMessagePreview,
    detail.rawErrorPreview,
    detail.rawErrorMessage,
  ]) {
    if (candidate && classifyErrorKey(candidate) === CoworkErrorI18nKey.RateLimit) {
      return CoworkErrorI18nKey.RateLimit;
    }
  }

  return null;
};

const translateCoworkErrorKey = (key: string): string => {
  if (key === CoworkErrorI18nKey.InsufficientBalance) {
    return i18nService.t('coworkErrorEnterpriseInsufficientBalance');
  }
  return i18nService.t(key);
};

export const resolveFriendlyCoworkErrorText = ({
  content,
  error,
  errorDetail,
}: FriendlyCoworkErrorInput): string => {
  if (hasBalanceEvidence(errorDetail)) {
    return translateCoworkErrorKey(CoworkErrorI18nKey.InsufficientBalance);
  }
  const detailKey = classifyRateLimitDetail(errorDetail);
  if (detailKey) return translateCoworkErrorKey(detailKey);

  const normalizedContent = content?.trim() ?? '';
  const normalizedError = error?.trim() ?? '';
  const contentKey = normalizedContent && isCoworkErrorI18nKey(normalizedContent)
    ? normalizedContent
    : null;
  const key = contentKey
    ?? (normalizedError ? classifyErrorKey(normalizedError) : null)
    ?? (normalizedContent ? classifyErrorKey(normalizedContent) : null);

  if (key) return translateCoworkErrorKey(key);
  return content ?? error ?? '';
};
