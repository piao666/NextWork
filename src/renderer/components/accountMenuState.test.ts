import { describe, expect, test } from 'vitest';

import {
  getAccountMenuDisplayName,
  maskPhoneLikeAccountName,
} from './accountMenuState';

// 2026-11-04：套餐展示 / 套餐层级 analytics / 最终奖励排序的用例已随对应实现删除
//（积分明细 GetProfileSummary 链路整体下线，creditItems 数据源不存在）。

const mobilePrefix = '188';
const mobileMiddle = '0000';
const mobileSuffix = '0000';
const mobileFixture = `${mobilePrefix}${mobileMiddle}${mobileSuffix}`;
const maskedMobileFixture = `${mobilePrefix}****${mobileSuffix}`;

const fallbackMobilePrefix = '199';
const fallbackMobileMiddle = '0000';
const fallbackMobileSuffix = '1234';
const fallbackMobileFixture = `${fallbackMobilePrefix}${fallbackMobileMiddle}${fallbackMobileSuffix}`;

describe('accountMenuState', () => {
  test('masks phone-like account names with prefix and suffix visible', () => {
    expect(maskPhoneLikeAccountName(mobileFixture)).toBe(maskedMobileFixture);
    expect(maskPhoneLikeAccountName(`+86${mobileFixture}`)).toBe(maskedMobileFixture);
    expect(maskPhoneLikeAccountName(`${mobilePrefix}-${mobileMiddle}-${mobileSuffix}`)).toBe(maskedMobileFixture);
    expect(maskPhoneLikeAccountName('Lobster User')).toBe('Lobster User');
  });

  test('keeps nickname priority while masking phone display values', () => {
    expect(getAccountMenuDisplayName({
      fallback: 'My Account',
      profileNickname: mobileFixture,
      userNickname: 'Tester',
      userPhone: fallbackMobileFixture,
    })).toBe(maskedMobileFixture);

    expect(getAccountMenuDisplayName({
      fallback: 'My Account',
      profileNickname: 'Tester',
      userPhone: fallbackMobileFixture,
    })).toBe('Tester');

    expect(getAccountMenuDisplayName({
      fallback: 'My Account',
      userPhone: `+86 ${fallbackMobilePrefix} ${fallbackMobileMiddle} ${fallbackMobileSuffix}`,
    })).toBe(`${fallbackMobilePrefix}****${fallbackMobileSuffix}`);

    expect(getAccountMenuDisplayName({
      fallback: 'My Account',
      userPhone: '1234',
    })).toBe('****1234');
  });
});
