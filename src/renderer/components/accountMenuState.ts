// 2026-11-04：getAccountPlanPresentation / getAccountPlanAnalyticsContext /
// getFinalRewards 及套餐层级（AccountPlanAnalyticsTier 等）已随积分明细
// （GetProfileSummary）链路删除——creditItems 数据源不存在，这些派生函数成为死代码。
// 本文件只剩账号显示名/手机号掩码逻辑（EnterpriseAccountMenu 在用）。

const MAINLAND_CHINA_MOBILE_PATTERN = /^1[3-9]\d{9}$/;

const normalizePotentialPhoneNumber = (value: string): string => (
  value.trim().replace(/[\s-]/g, '').replace(/^\+?86/, '')
);

export function maskPhoneLikeAccountName(value?: string | null): string {
  const trimmedValue = value?.trim();
  if (!trimmedValue) return '';

  const normalizedPhone = normalizePotentialPhoneNumber(trimmedValue);
  if (MAINLAND_CHINA_MOBILE_PATTERN.test(normalizedPhone)) {
    return `${normalizedPhone.slice(0, 3)}****${normalizedPhone.slice(-4)}`;
  }

  return trimmedValue;
}

export function getAccountMenuDisplayName(input: {
  fallback: string;
  profileNickname?: string | null;
  userNickname?: string | null;
  userPhone?: string | null;
}): string {
  const profileName = maskPhoneLikeAccountName(input.profileNickname);
  if (profileName) return profileName;

  const userName = maskPhoneLikeAccountName(input.userNickname);
  if (userName) return userName;

  const normalizedPhone = normalizePotentialPhoneNumber(input.userPhone ?? '');
  if (MAINLAND_CHINA_MOBILE_PATTERN.test(normalizedPhone)) {
    return `${normalizedPhone.slice(0, 3)}****${normalizedPhone.slice(-4)}`;
  }
  if (normalizedPhone) {
    return `****${normalizedPhone.slice(-4)}`;
  }

  return input.fallback;
}
