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

/**
 * zs-admin 刷新令牌接口的业务契约（AuthController#refreshToken）：
 *
 * - 路径是 `/admin-api/system/auth/refresh-token`（**不是** `/auth/refresh`）。
 *   `/auth/refresh` 在 zs-admin 不存在，安全链会把未知路径当未认证请求并回
 *   HTTP 200 信封 `{"code":401,"msg":"账号未登录"}` —— 这个兜底响应极容易被
 *   误读成「端点存在但 token 无效」（2026-10-26 就是这么误判的，导致 refresh
 *   从未成功过一次，过期后只能被误判终态、清掉登录态）。
 * - `@PermitAll` + `@RequestParam`：refreshToken 必须放 query，JSON body 不被读取。
 * - 刷新令牌无效/已被删除时返回业务码 400 + 该文案（终态，应引导重新登录），
 *   不能当成瞬态失败，否则用户会卡在「暂时不可用」的死循环里。
 */
export const EnterpriseRefreshTokenError = {
  InvalidCode: 400,
  InvalidMessage: '无效的刷新令牌',
} as const;

/** 构造刷新令牌 URL：refreshToken 走 query（契约见 EnterpriseRefreshTokenError）。 */
export function buildEnterpriseRefreshTokenUrl(baseUrl: string, refreshToken: string): string {
  const url = new URL(EnterpriseAuthEndpoint.RefreshToken, baseUrl);
  url.searchParams.set('refreshToken', refreshToken);
  return url.toString();
}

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
