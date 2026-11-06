export const EnterpriseLoginMethod = {
  Sms: 'sms',
  Password: 'password',
} as const;
export type EnterpriseLoginMethod = typeof EnterpriseLoginMethod[keyof typeof EnterpriseLoginMethod];

export const EnterpriseLoginNextAction = {
  DirectLogin: 'direct_login',
  SelectEnterprise: 'select_enterprise',
} as const;
export type EnterpriseLoginNextAction = typeof EnterpriseLoginNextAction[keyof typeof EnterpriseLoginNextAction];

export const EnterpriseAuthEndpoint = {
  SendSmsCode: '/admin-api/system/auth/send-sms-code',
  SmsLogin: '/admin-api/system/auth/sms-login',
  SmsLoginConfirm: '/admin-api/system/auth/sms-login-confirm',
  PasswordLogin: '/admin-api/system/auth/password-login',
  RefreshToken: '/admin-api/system/auth/refresh-token',
  UpdateOwnPassword: '/admin-api/system/user/profile/update-password',
  User: '/admin-api/system/user/get',
} as const;

export const EnterpriseAuthCode = {
  Success: 0,
  Unauthorized: 401,
  Forbidden: 403,
  InvalidCredentials: 1002000000,
  UserDisabled: 1002000001,
  PreLoginExpired: 1002000016,
  EnterpriseDisabled: 1002000019,
  InvalidOldPassword: 1002003005,
} as const;

export const EnterpriseAuthStorageKey = {
  UserConfig: 'user_config',
  Tokens: 'auth_tokens',
  NewapiConfig: 'newapi_config',
} as const;

export const ENTERPRISE_AUTH_TIMEOUT_MS = 15_000;

export type EnterpriseTokenExpiry = string | number;

export function isValidEnterpriseTokenExpiry(value: unknown): value is EnterpriseTokenExpiry {
  return typeof value === 'string'
    ? value.trim().length > 0
    : typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export interface EnterpriseLoginCredentials {
  userId: number;
  accessToken: string;
  refreshToken: string;
  expiresTime: EnterpriseTokenExpiry;
  deptId?: number;
}

export interface PasswordLoginData extends EnterpriseLoginCredentials {
  deptId: number;
  nextAction: typeof EnterpriseLoginNextAction.DirectLogin;
}

export interface PasswordLoginRequest {
  username: string;
  password: string;
}

export interface UpdateOwnPasswordRequest {
  oldPassword?: string;
  newPassword: string;
}

export interface EnterpriseAuthFailure {
  success: false;
  message: string;
  code?: number;
  cancelled?: boolean;
}

export type PasswordLoginResult = { success: true; data: PasswordLoginData } | EnterpriseAuthFailure;
export type UpdateOwnPasswordResult = { success: true } | EnterpriseAuthFailure;
