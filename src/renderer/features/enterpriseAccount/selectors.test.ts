import { AuthSubscriptionStatus } from '@shared/auth/constants';
import { EnterpriseAccountMode, EnterprisePaymentMethod } from '@shared/enterpriseAccount/constants';
import type { EnterprisePaymentConfig } from '@shared/enterpriseAccount/types';
import { describe, expect, test } from 'vitest';

import type { RootState } from '../../store';
import {
  selectIsEnterpriseAccount,
  selectIsPostpaidEnterpriseAccount,
  selectShowEnterpriseComputeBalance,
} from './selectors';

interface SelectorStateOptions {
  paymentConfig?: EnterprisePaymentConfig;
  isLoggedIn?: boolean;
  contextPresent?: boolean;
  ownerAccountKey?: string | null;
  quotaAccountMode?: 'personal' | 'enterprise';
  subscriptionStatus?: string;
  userAccountMode?: 'personal' | 'enterprise';
}

const createState = ({
  paymentConfig,
  isLoggedIn = true,
  contextPresent = false,
  ownerAccountKey = 'personal:6',
  quotaAccountMode = EnterpriseAccountMode.Personal,
  subscriptionStatus = AuthSubscriptionStatus.Free,
  userAccountMode = EnterpriseAccountMode.Personal,
}: SelectorStateOptions = {}): RootState => ({
  login: {
    isLoggedIn,
    isLoading: false,
    userInfo: { id: '6', phone: '', paymentConfig },
    error: null,
    countdown: 0,
  },
  auth: {
    isLoggedIn: true,
    isLoading: false,
    sessionStatus: 'authenticated',
    user: {
      yid: 'tester',
      nickname: 'Tester',
      avatarUrl: null,
      accountMode: userAccountMode,
    },
    quota: {
      planName: 'Free',
      subscriptionStatus,
      creditsLimit: 100,
      creditsUsed: 0,
      creditsRemaining: 100,
      accountMode: quotaAccountMode,
    },
    profileSummary: null,
    ownerAccountKey,
    accountGeneration: 1,
  },
  enterpriseAccount: {
    context: contextPresent
      ? {} as RootState['enterpriseAccount']['context']
      : null,
  },
} as RootState);

describe('enterprise payment presentation', () => {
  test('hides compute balance and its recharge entry for postpaid enterprises', () => {
    const state = createState({
      paymentConfig: { paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: false },
    });
    expect(selectIsPostpaidEnterpriseAccount(state)).toBe(true);
    expect(selectShowEnterpriseComputeBalance(state)).toBe(false);
  });

  test('keeps prepaid and legacy users on the existing presentation', () => {
    for (const state of [createState(), createState({
      paymentConfig: { paymentMethod: EnterprisePaymentMethod.Prepaid, showComputeBalance: true },
    })]) {
      expect(selectIsPostpaidEnterpriseAccount(state)).toBe(false);
      expect(selectShowEnterpriseComputeBalance(state)).toBe(true);
    }
  });

  test('never shows postpaid balance even if the backend visibility flag is inconsistent', () => {
    const state = createState({
      paymentConfig: { paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: true },
    });
    expect(selectShowEnterpriseComputeBalance(state)).toBe(false);
  });

  test('respects an explicit backend request to hide the balance', () => {
    const state = createState({
      paymentConfig: { paymentMethod: EnterprisePaymentMethod.Prepaid, showComputeBalance: false },
    });
    expect(selectShowEnterpriseComputeBalance(state)).toBe(false);
  });

  test('ignores cached payment configuration after logout', () => {
    const state = createState({
      isLoggedIn: false,
      paymentConfig: { paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: false },
    });
    expect(selectIsPostpaidEnterpriseAccount(state)).toBe(false);
  });
});

describe('selectIsEnterpriseAccount', () => {
  test('allows a personal account to participate in personal credit campaigns', () => {
    expect(selectIsEnterpriseAccount(createState())).toBe(false);
  });

  test('recognizes every persisted enterprise account marker', () => {
    expect(selectIsEnterpriseAccount(createState({ contextPresent: true }))).toBe(true);
    expect(selectIsEnterpriseAccount(createState({ ownerAccountKey: 'enterprise:6:1001' })))
      .toBe(true);
    expect(selectIsEnterpriseAccount(createState({
      userAccountMode: EnterpriseAccountMode.Enterprise,
    }))).toBe(true);
    expect(selectIsEnterpriseAccount(createState({
      quotaAccountMode: EnterpriseAccountMode.Enterprise,
    }))).toBe(true);
    expect(selectIsEnterpriseAccount(createState({
      subscriptionStatus: AuthSubscriptionStatus.Enterprise,
    }))).toBe(true);
  });

  test('becomes eligible again after switching back to the personal account', () => {
    const enterpriseState = createState({
      contextPresent: true,
      ownerAccountKey: 'enterprise:6:1001',
      quotaAccountMode: EnterpriseAccountMode.Enterprise,
      subscriptionStatus: AuthSubscriptionStatus.Enterprise,
      userAccountMode: EnterpriseAccountMode.Enterprise,
    });
    const personalState = createState();

    expect(selectIsEnterpriseAccount(enterpriseState)).toBe(true);
    expect(selectIsEnterpriseAccount(personalState)).toBe(false);
  });
});
