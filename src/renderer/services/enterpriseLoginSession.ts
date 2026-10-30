import { EnterpriseAuthStorageKey, type EnterpriseLoginCredentials, isValidEnterpriseTokenExpiry } from '@shared/auth/enterpriseAuth';
import type { EnterprisePaymentConfig } from '@shared/enterpriseAccount/types';

import type { EnterpriseIdentity, UserInfo } from '../store/slices/loginSlice';
import { getEnterpriseRoleDisplayLabel } from '../utils/enterpriseRole';

export const EnterpriseLoginSessionIssue = {
  Cancelled: 'enterpriseAuthLoginCancelled',
  InvalidResponse: 'enterpriseAuthInvalidResponse',
  Profile: 'enterpriseAuthProfileFailed',
  Storage: 'enterpriseAuthSessionSaveFailed',
  Models: 'enterpriseAuthModelSyncFailed',
} as const;

export class EnterpriseLoginSessionError extends Error {
  constructor(readonly issue: typeof EnterpriseLoginSessionIssue[keyof typeof EnterpriseLoginSessionIssue], readonly originalError?: unknown) {
    super(issue);
  }
}

export interface EnterpriseLoginProfile {
  success: boolean;
  code?: number;
  httpStatus?: number;
  deptId?: number;
  username?: string;
  phone?: string;
  nickname?: string;
  enterpriseName?: string;
  role?: string;
  roleId?: number;
  apiKey?: string;
  apiUrl?: string;
  message?: string;
}

export interface EnterpriseLoginSessionInput {
  credentials: EnterpriseLoginCredentials;
  phone?: string;
  username?: string;
  enterprise?: EnterpriseIdentity;
  waitForModels?: boolean;
}

interface EnterpriseLoginSessionDependencies {
  isCurrent: () => boolean;
  getProfile: (userId: number, token: string) => Promise<EnterpriseLoginProfile>;
  getBalance: (deptId: number, token: string) => Promise<{ success: boolean; balance?: number }>;
  getPaymentConfig: (enterpriseId: number, token: string) => Promise<EnterprisePaymentConfig | null>;
  getTokens: () => Promise<{ accessToken?: string } | null>;
  set: (key: string, value: unknown) => Promise<unknown>;
  loadModels: () => Promise<boolean>;
  connect: (token: string) => void;
}

const requiredUserFields = ['id', 'token', 'refreshToken', 'deptId'] as const;

export function getMissingEnterpriseUserFields(user: UserInfo | null): string[] {
  if (!user) return [...requiredUserFields];
  return requiredUserFields.filter(field => typeof user[field] !== 'string' || !user[field]?.trim());
}

export async function completeEnterpriseLoginSession(
  input: EnterpriseLoginSessionInput,
  dependencies: EnterpriseLoginSessionDependencies,
): Promise<UserInfo> {
  const ensureCurrent = () => {
    if (!dependencies.isCurrent()) throw new EnterpriseLoginSessionError(EnterpriseLoginSessionIssue.Cancelled);
  };
  ensureCurrent();
  const { credentials, enterprise } = input;
  if (!Number.isSafeInteger(credentials.userId) || credentials.userId <= 0
    || !credentials.accessToken?.trim() || !credentials.refreshToken?.trim() || !isValidEnterpriseTokenExpiry(credentials.expiresTime)) {
    throw new EnterpriseLoginSessionError(EnterpriseLoginSessionIssue.InvalidResponse);
  }
  const profile = await dependencies.getProfile(credentials.userId, credentials.accessToken);
  ensureCurrent();
  const deptId = credentials.deptId ?? profile.deptId;
  if (!deptId || !Number.isSafeInteger(deptId) || deptId <= 0
    || (profile.deptId !== undefined && profile.deptId !== deptId)) {
    throw new EnterpriseLoginSessionError(EnterpriseLoginSessionIssue.Profile);
  }
  if (!profile.success) throw new EnterpriseLoginSessionError(EnterpriseLoginSessionIssue.Profile);
  const user: UserInfo = {
    id: String(credentials.userId),
    username: profile.username || input.username,
    phone: profile.phone || input.phone || '',
    nickname: enterprise?.nickname || profile.nickname || input.username,
    userName: enterprise?.nickname || profile.nickname,
    deptId: String(deptId),
    enterpriseId: deptId,
    enterpriseName: enterprise?.enterpriseName || profile.enterpriseName,
    role: enterprise ? getEnterpriseRoleDisplayLabel(enterprise.roleId, enterprise.role)
      : profile.role || getEnterpriseRoleDisplayLabel(undefined),
    roleId: enterprise?.roleId ?? profile.roleId,
    token: credentials.accessToken,
    refreshToken: credentials.refreshToken,
    expiresTime: credentials.expiresTime,
  };
  const [balance, paymentConfig] = await Promise.all([
    dependencies.getBalance(deptId, credentials.accessToken),
    dependencies.getPaymentConfig(deptId, credentials.accessToken),
  ]);
  ensureCurrent();
  if (balance.success && balance.balance !== undefined) user.computeBalance = balance.balance;
  if (paymentConfig) user.paymentConfig = paymentConfig;

  let persistenceStarted = false;
  let loadingModels = false;
  try {
    persistenceStarted = true;
    await dependencies.set(EnterpriseAuthStorageKey.Tokens, {
      accessToken: credentials.accessToken,
      refreshToken: credentials.refreshToken,
    });
    ensureCurrent();
    await dependencies.set(EnterpriseAuthStorageKey.NewapiConfig, profile.apiKey && profile.apiUrl
      ? { apiKey: profile.apiKey, apiUrl: profile.apiUrl } : null);
    ensureCurrent();
    await dependencies.set(EnterpriseAuthStorageKey.UserConfig, { isLoggedIn: true, userInfo: user });
    ensureCurrent();
    loadingModels = true;
    if (input.waitForModels !== false && !await dependencies.loadModels()) {
      throw new EnterpriseLoginSessionError(EnterpriseLoginSessionIssue.Models);
    }
    ensureCurrent();
    dependencies.connect(credentials.accessToken);
    return user;
  } catch (error) {
    if (persistenceStarted) {
      try {
        const tokens = await dependencies.getTokens();
        if (tokens?.accessToken === credentials.accessToken) {
          await dependencies.set(EnterpriseAuthStorageKey.Tokens, null);
          await dependencies.set(EnterpriseAuthStorageKey.UserConfig, { isLoggedIn: false, userInfo: null });
          await dependencies.set(EnterpriseAuthStorageKey.NewapiConfig, null);
        }
      } catch {
        console.error('[EnterpriseAuth] Failed to clear an incomplete login session');
      }
    }
    if (error instanceof EnterpriseLoginSessionError) throw error;
    throw new EnterpriseLoginSessionError(loadingModels ? EnterpriseLoginSessionIssue.Models : EnterpriseLoginSessionIssue.Storage, error);
  }
}
