import {
  type AuthLifecycleEvent,
  AuthLifecycleEventType,
  type AuthLoginResult,
  type AuthSessionChangedEvent,
  AuthSessionStatus,
} from '@shared/auth/constants';
import { parseModelThinkingConfig, ProviderName } from '@shared/providers';
import { parseLobsterAIRequestCapabilities } from '@shared/providers/lobsterAIRequestOptions';
import type { ModelRuntimeProfile } from '@shared/providers/modelRuntimeProfiles';

import { store } from '../store';
import {
  setAuthExpired,
  setAuthLoading,
  setAuthTemporarilyUnavailable,
  setLoggedIn,
  setLoggedOut,
  setProfileSummary,
  updateQuota,
  type UserProfile,
  type UserQuota,
} from '../store/slices/authSlice';
import { clearPendingPermissions, setSessions } from '../store/slices/coworkSlice';
import type { UserInfo } from '../store/slices/loginSlice';
import type { Model } from '../store/slices/modelSlice';
import {
  clearServerModels,
  setServerModels,
} from '../store/slices/modelSlice';
import {
  getEnterpriseRoleDisplayLabel,
  pickPrimaryEnterpriseRole,
} from '../utils/enterpriseRole';
import { i18nService } from './i18n';
import { LogReporterAction, reportYdAnalyzer } from './logReporter';
import { localStore } from './store';
import { websocketService } from './websocket';

const USER_CONFIG_KEY = 'user_config';
const NEWAPI_CONFIG_KEY = 'newapi_config';

/**
 * api:fetch 失败时的用户提示。超时（AbortSignal.timeout 触发，main 侧 statusText/error
 * 为 abort/timeout 文案）和「连不上」要分开讲：否则请求明明已经发出、只是没等到响应，
 * 用户看到「网络连接失败」会一直重试同一条挂住的路径。
 */
const describeFetchFailure = (response: { statusText?: string; error?: string }): string => {
  const detail = `${response.statusText || ''} ${response.error || ''}`;
  return /abort|timeout|timed out/i.test(detail)
    ? '登录请求超时，请重试'
    : '网络连接失败，请检查网络后重试';
};

interface AuthStateRefreshResult {
  isLoggedIn: boolean;
  user: UserProfile | null;
  quota: UserQuota | null;
}

export const canEnterAppAfterModelSync = (result: {
  success: boolean;
  models?: unknown[];
}): boolean => result.success && Array.isArray(result.models) && result.models.length > 0;

// ==================== 短信验证码相关类型 ====================

export interface SendCodeRequest {
  phone: string;
}

export interface SendSmsCodeResponse {
  code: number;
  msg: string;
  data: boolean;
}

export interface SendCodeResponse {
  success: boolean;
  message: string;
  expireSeconds?: number;
}

export interface LoginRequest {
  phone: string;
  code: string;
}

export interface LoginResponse {
  success: boolean;
  message: string;
  user?: UserInfo;
  token?: string;
}

export interface SmsLoginResponse {
  code: number;
  msg: string;
  data: SmsLoginData | null;
}

export interface SmsLoginData {
  userId: number;
  accessToken: string;
  refreshToken: string;
  expiresTime: string;
}

// ==================== 多企业登录相关类型 ====================

// 企业身份信息（从接口文档）
export interface EnterpriseIdentity {
  userId: number;              // 用户记录ID（仅展示用）
  deptId: number;              // 企业ID（用于登录确认）
  enterpriseName: string;      // 企业名称
  role: string;                // 角色名称（如：普通角色、企业管理、财务管理）
  roleId: number;              // 角色ID（用于唯一标识）
  nickname: string;            // 用户在该企业的昵称
}

// 多企业登录响应
export interface MultiEnterpriseSmsLoginData {
  userId: number | null;
  accessToken: string | null;
  refreshToken: string | null;
  expiresTime: string | null;
  nextAction: 'direct_login' | 'select_enterprise' | null;
  preLoginToken: string | null;
  enterprises: EnterpriseIdentity[] | null;
}

// 登录确认请求
export interface LoginConfirmRequest {
  preLoginToken: string;
  deptId: number;
}

// 登录确认响应
export interface LoginConfirmData {
  userId: number;
  accessToken: string;
  refreshToken: string;
  expiresTime: string;
}

// 企业余额响应
export interface EnterpriseBalanceResponse {
  code: number;
  msg: string;
  data: {
    deptId: number;
    balance: number;
  } | null;
}

// 临时 Token 请求
export interface IssueTempTokenRequest {
  scene: string;
}

// 临时 Token 响应
export interface IssueTempTokenResponse {
  code: number;
  msg: string;
  data: {
    identityToken: string;
    expiresInSeconds: number;
  } | null;
}

// 用户 newapi 配置接口
export interface UserNewapiConfigResponse {
  code: number;
  msg: string;
  data: {
    id: number;
    username: string;
    nickname: string;
    deptId: number; // 部门ID
    deptName?: string; // 企业名称
    apiKey: string | null;
    apiUrl: string | null;
    roles?: Array<{ id: number; name: string }>; // 角色数组
    [key: string]: any;
  } | null;
}

// Newapi 配置
export interface NewapiConfig {
  apiKey: string;
  apiUrl: string;
}

export interface PricingCatalogTextModel {
  modelId?: unknown;
  modelName?: unknown;
  provider?: unknown;
  providerLabel?: unknown;
  supportsImage?: unknown;
  supportsThinking?: unknown;
  thinkingConfig?: unknown;
  contextWindow?: unknown;
  explicitContextCache?: unknown;
  costMultiplier?: unknown;
  description?: unknown;
  moreModel?: unknown;
  iconUrl?: unknown;
  iconUrlDark?: unknown;
}

export interface PricingCatalogResponse {
  textModels?: PricingCatalogTextModel[];
  imageModels?: unknown[];
  videoModels?: unknown[];
}

export interface AvailableServerModelEntry {
  modelId: string;
  modelName: string;
  provider: string;
  apiFormat: string;
  runtimeProfile?: ModelRuntimeProfile;
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  thinkingConfig?: unknown;
  requestCapabilities?: unknown;
  supportsToolCalling?: boolean;
  agenticReady?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  explicitContextCache?: boolean;
  costMultiplier?: number;
  description?: string;
  moreModel?: boolean;
  accessible?: boolean;
  restrictionHint?: string;
  isDefaultText?: number;
  isDefaultImage?: number;
  modelType?: number;
  hideInUI?: boolean;
  iconUrl?: string;
  iconUrlDark?: string;
  group?: string;
  priceIndex?: number;
  sortOrder?: number;
  tags?: string[];
}

const readString = (value: unknown): string => (
  typeof value === 'string' ? value.trim() : ''
);

const readPositiveNumber = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined
);

type AuthRendererLogLevel = 'debug' | 'info' | 'warn';

const writeAuthRendererLog = (
  level: AuthRendererLogLevel,
  message: string,
  error?: unknown,
): void => {
  if (level === 'warn') {
    if (error === undefined) {
      console.warn(`[Auth] ${message}`);
    } else {
      console.warn(`[Auth] ${message}:`, error);
    }
  } else if (level === 'debug') {
    console.debug(`[Auth] ${message}`);
  } else {
    console.log(`[Auth] ${message}`);
  }

  try {
    window.electron?.log?.fromRenderer?.(level, 'AuthService', message);
  } catch {
    // Logging is best-effort and must never interrupt authentication.
  }
};

const reportAuthLifecycleEvent = (event: AuthLifecycleEvent): void => {
  void reportYdAnalyzer({
    action: LogReporterAction.AuthLifecycle,
    event_type: event.eventType,
    outcome: event.outcome,
    reason: 'reason' in event ? event.reason : undefined,
    duration_ms: 'durationMs' in event ? event.durationMs : undefined,
    failure_kind: 'failureKind' in event ? event.failureKind : undefined,
    http_status: 'httpStatus' in event ? event.httpStatus : undefined,
    error_code: 'errorCode' in event ? event.errorCode : undefined,
    joined_requests: 'joinedRequests' in event ? event.joinedRequests : undefined,
  });
};

export function mapPricingCatalogTextModelsToServerModels(
  textModels: PricingCatalogTextModel[],
): Model[] {
  return textModels.flatMap((model): Model[] => {
    const modelId = readString(model.modelId);
    if (!modelId) return [];

    const modelName = readString(model.modelName) || modelId;
    const provider = readString(model.providerLabel)
      || readString(model.provider)
      || 'NextWork';
    const contextWindow = readPositiveNumber(model.contextWindow);
    const costMultiplier = readPositiveNumber(model.costMultiplier);
    const thinkingConfig = model.supportsThinking === true
      ? parseModelThinkingConfig(model.thinkingConfig)
      : undefined;

    return [{
      id: modelId,
      name: modelName,
      provider,
      providerKey: ProviderName.LobsteraiServer,
      isServerModel: true,
      supportsImage: model.supportsImage === true,
      supportsThinking: model.supportsThinking === true,
      thinkingConfig,
      explicitContextCache: model.explicitContextCache === true,
      description: readString(model.description) || undefined,
      costMultiplier,
      contextWindow,
      moreModel: model.moreModel === true,
      iconUrl: readString(model.iconUrl) || undefined,
      iconUrlDark: readString(model.iconUrlDark) || undefined,
      accessible: false,
    }];
  });
}

export function mapPricingCatalogToPublicServerModels(
  catalog: PricingCatalogResponse,
): Model[] {
  return mapPricingCatalogTextModelsToServerModels(
    Array.isArray(catalog.textModels) ? catalog.textModels : [],
  );
}

export interface LogoutResponse {
  code: number;
  msg: string;
  data: boolean;
}

export function mapAvailableServerModelsToModels(
  models: AvailableServerModelEntry[],
): Model[] {
  return models.map(model => {
    const thinkingConfig = model.supportsThinking === true
      ? parseModelThinkingConfig(model.thinkingConfig)
      : undefined;
    const requestCapabilities = parseLobsterAIRequestCapabilities(model.requestCapabilities);
    return {
      id: model.modelId,
      name: model.modelName,
      provider: model.provider,
      providerKey: ProviderName.LobsteraiServer,
      isServerModel: true,
      serverApiFormat: model.apiFormat,
      runtimeProfile: model.runtimeProfile,
      supportsImage: model.supportsImage ?? false,
      supportsVideo: model.supportsVideo ?? false,
      supportsThinking: model.supportsThinking ?? false,
      thinkingConfig,
      requestCapabilities,
      supportsToolCalling: model.supportsToolCalling,
      agenticReady: model.agenticReady,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      explicitContextCache: model.explicitContextCache ?? false,
      description: model.description,
      costMultiplier: model.costMultiplier,
      moreModel: model.moreModel === true,
      accessible: model.accessible ?? true,
      restrictionHint: model.restrictionHint ?? undefined,
      isDefault: model.isDefaultText === 1,
      isDefaultImageModel: model.isDefaultImage === 1,
      modelType: model.modelType,
      hideInUI: model.hideInUI ?? false,
      iconUrl: model.iconUrl,
      iconUrlDark: model.iconUrlDark,
      group: model.group,
      priceIndex: model.priceIndex,
      sortOrder: model.sortOrder,
      tags: model.tags,
    };
  });
}

class AuthService {
  private unsubCallback: (() => void) | null = null;
  private unsubLifecycleEvent: (() => void) | null = null;
  private unsubQuotaChanged: (() => void) | null = null;
  private unsubSessionChanged: (() => void) | null = null;
  private unsubWindowState: (() => void) | null = null;
  private handleModelListUpdateBound: (() => void) | null = null;
  private lastRefreshTime = 0;
  private loginAttemptSequence = 0;

  /**
   * Initialize: try to restore login state from persisted token.
   */
  async init() {
    // Clean up any existing listeners to prevent stacking on repeated init()
    this.destroy();

    // Register WebSocket-driven model refresh before any early return paths
    // so restored login sessions also receive live model-list updates.
    this.handleModelListUpdateBound = () => {
      const state = store.getState();
      const isLoggedIn = state.auth.isLoggedIn || state.login.isLoggedIn;
      if (!isLoggedIn) {
        console.log('[AuthService] Skipping model-list-update refresh because user is not logged in');
        return;
      }
      console.log('[AuthService] Received model-list-update event, refreshing server models');
      // ⚠️ force 不能去掉，这是「后台改了模型」唯一的权威信号。服务端推这个事件的
      // 全部意义就是「你自己那份清单过期了，来拿新的」。
      //
      // 不带 force 会吃主进程那份 60s TTL 缓存（main.ts 的 loadServerModelCatalog 里
      // SERVER_MODEL_CATALOG_TTL_MS）—— 收到推送后拿回来的还是旧清单，被后台停用的
      // 模型仍留在 availableModels 里：红字不出现、定时任务照样跑得动，socket 等于白
      // 监听（2026-09-28 用户报的就是这条）。
      //
      // 但 force 的代价见 refreshServerModels 的注释：会触发配置同步与引擎 reload，
      // 能作废正在跑的那一轮。所以**只有这一处和显式动作配 force**，别扩散。
      void this.refreshServerModels();
    };
    websocketService.on('model-list-update', this.handleModelListUpdateBound);

    // Register listeners before any restore branch can return early.
    this.unsubCallback = window.electron.auth.onCallback(async ({ code }: { code: string }) => {
      await this.handleCallback(code);
    });
    this.unsubSessionChanged = window.electron.auth.onSessionChanged(event => {
      void this.handleSessionChanged(event);
    });
    this.unsubLifecycleEvent = window.electron.auth.onLifecycleEvent(reportAuthLifecycleEvent);
    this.unsubQuotaChanged = window.electron.auth.onQuotaChanged(() => {
      this.refreshQuota();
      void this.fetchProfileSummary();
      // 不 force：配额变化只说明「额度变了」，不是「模型列表变了」的信号。
      // 给它 force 会每次真打平台接口 + 可能触发一次引擎 reload，重载直接作废正在
      // 跑的定时任务（2026-09-28 踩过）。判据与代价见 refreshServerModels 的注释。
      this.loadServerModels();
    });
    this.unsubWindowState = window.electron.window.onStateChanged((state: any) => {
      if (state.isFocused && store.getState().auth.isLoggedIn) {
        const now = Date.now();
        if (now - this.lastRefreshTime > 30_000) {
          this.lastRefreshTime = now;
          this.refreshQuota();
          void this.fetchProfileSummary();
          // 不 force：用户来回切窗口就真打一次平台接口 + 可能触发一次引擎 reload，
      // 代价远大于收益（30s 节流也挡不住切得勤的时候）。同上，见 refreshServerModels。
      this.loadServerModels();
        }
      }
    });

    store.dispatch(setAuthLoading(true));
    try {
      // 首先尝试从 localStore 恢复 SMS 登录状态
      const userConfig = await localStore.getItem<{ isLoggedIn: boolean; userInfo: UserInfo | null }>(USER_CONFIG_KEY);
      if (userConfig && userConfig.isLoggedIn && userConfig.userInfo) {
        console.log('[AuthService] Restoring SMS login state from localStore');
        
        // 校验必需的登录参数是否完整
        const isValid = this.validateUserInfo(userConfig.userInfo);
        if (!isValid) {
          console.warn('[AuthService] 用户信息不完整，需要重新登录');
          console.warn('[AuthService] 缺失的字段:', this.getMissingFields(userConfig.userInfo));
          await this.forceLogout('版本更新后需要重新登录以获取完整信息');
          store.dispatch(setAuthLoading(false));
          return;
        }
        
        // 🔥 检查是否缺少显示字段（兼容旧版本）
        const needsUpdate = this.needsUserInfoUpdate(userConfig.userInfo);
        if (needsUpdate) {
          console.log('[AuthService] 检测到用户信息不完整，尝试自动补全...');
          try {
            // 尝试从后端获取完整信息
            const userId = parseInt(userConfig.userInfo.id);
            const newapiConfig = await this.getUserNewapiConfig(userId, userConfig.userInfo.token!);
            
            if (newapiConfig.success) {
              // 补全用户信息
              if (newapiConfig.nickname && !userConfig.userInfo.userName) {
                userConfig.userInfo.nickname = newapiConfig.nickname;
                userConfig.userInfo.userName = newapiConfig.nickname;
              }
              if (newapiConfig.enterpriseName && !userConfig.userInfo.enterpriseName) {
                userConfig.userInfo.enterpriseName = newapiConfig.enterpriseName;
              }
              if (newapiConfig.role && !userConfig.userInfo.role) {
                userConfig.userInfo.role = newapiConfig.role;
              }
              if (newapiConfig.roleId != null && userConfig.userInfo.roleId == null) {
                userConfig.userInfo.roleId = newapiConfig.roleId;
              }
              
              // 保存更新后的用户信息
              this.saveUserToConfig(userConfig.userInfo);
              console.log('[AuthService] 用户信息已自动补全');
            } else {
              // 如果获取失败，检查是否是因为 token 过期
              if (newapiConfig.message && (newapiConfig.message.includes('未登录') || newapiConfig.message.includes('401'))) {
                console.warn('[AuthService] Token 已过期，需要重新登录');
                await this.forceLogout('登录已过期，请重新登录');
                store.dispatch(setAuthLoading(false));
                return;
              }
              console.warn('[AuthService] 无法获取完整用户信息，将使用现有数据:', newapiConfig.message);
            }
          } catch (error) {
            console.error('[AuthService] 补全用户信息失败:', error);
            // 如果是 UNAUTHORIZED 错误，强制登出
            if (error instanceof Error && error.message === 'UNAUTHORIZED') {
              console.warn('[AuthService] Token 无效，强制重新登录');
              await this.forceLogout('登录已过期，请重新登录');
              store.dispatch(setAuthLoading(false));
              return;
            }
            // 其他错误，继续使用现有数据，不强制登出
          }
        }
        
        const { loginSuccess } = await import('../store/slices/loginSlice');
        
        // 恢复 auth_tokens 到 sqliteStore
        if (userConfig.userInfo.token && userConfig.userInfo.refreshToken) {
          // console.log('[AuthService] Restoring auth tokens to sqliteStore...');
          await window.electron.store.set('auth_tokens', {
            accessToken: userConfig.userInfo.token,
            refreshToken: userConfig.userInfo.refreshToken,
          });
          // console.log('[AuthService] Auth tokens restored');
        }
        
        // 初始化 WebSocket 连接
        if (userConfig.userInfo.token) {
          console.log('[AuthService] ✅ Initializing WebSocket connection...');
          
          // 先断开旧连接（如果存在）
          websocketService.disconnect();
          // 用新 token 连接
          websocketService.connect(userConfig.userInfo.token);
        }
        
        const canContinueLogin = await this.loadServerModels();
        if (!canContinueLogin) {
          store.dispatch(setLoggedOut());
          store.dispatch(setAuthLoading(false));
          return;
        }
        store.dispatch(loginSuccess(userConfig.userInfo));
        store.dispatch(setAuthLoading(false));
        void this.fetchProfileSummary();
        this.refreshQuota();
        // 旧版企业账号登录只写 user_config，portal auth slice 从未初始化，
        // 导致文件云端/站点把这些已登录账号当未登录。这里预热一次 portal auth，
        // 把账号快照持久化到 auth_user 并填充 state.auth（不清理失败无副作用）。
        void this.refreshAuthState({ reportLifecycle: false });
        return;
      }

      // 如果没有 SMS 登录状态，尝试 OAuth 登录状态
      const pendingCode = await window.electron.auth.getPendingCallback();
      let handledPendingCode = false;
      if (pendingCode) {
        handledPendingCode = await this.handleCallback(pendingCode);
      }
      if (!handledPendingCode) {
        await this.refreshAuthState({
          clearOnFailure: true,
          reportLifecycle: true,
        });
      }
    } catch (error) {
      console.error('[AuthService] Failed to restore login state:', error);
      store.dispatch(setAuthTemporarilyUnavailable({
        hasCredentials: store.getState().auth.isLoggedIn,
      }));
      reportAuthLifecycleEvent({
        eventType: AuthLifecycleEventType.Restore,
        outcome: AuthSessionStatus.TemporarilyUnavailable,
      });
    }
  }

  /**
   * Initiate login (opens system browser).
   */
  async login(): Promise<AuthLoginResult> {
    const attemptId = ++this.loginAttemptSequence;
    writeAuthRendererLog('info', `login attempt ${attemptId} started`);

    try {
      const loginUrl = await this.fetchLoginUrl();
      const result = await window.electron.auth.login(loginUrl);
      if (result.success) {
        writeAuthRendererLog('info', `login attempt ${attemptId} handed off to the system browser`);
      } else {
        writeAuthRendererLog('warn', `login attempt ${attemptId} could not open the system browser`);
      }
      return result;
    } catch (error) {
      writeAuthRendererLog('warn', `login attempt ${attemptId} failed before browser handoff`, error);
      throw error;
    }
  }

  /**
   * Fetch login URL from overmind, fallback to server base + /login.
   */
  private async fetchLoginUrl(): Promise<string> {
    const { getLoginOvermindUrl } = await import('./endpoints');
    const url = getLoginOvermindUrl();
    try {
      const response = await window.electron.api.fetch({
        url,
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (response.ok && typeof response.data === 'object' && response.data !== null) {
        const value = (response.data as any)?.data?.value;
        if (typeof value === 'string' && value.trim()) {
          writeAuthRendererLog('debug', 'resolved login URL from overmind');
          return value.trim();
        }
      }
    } catch (e) {
      writeAuthRendererLog('warn', 'failed to resolve login URL from overmind', e);
    }
    // Fallback: use Portal login page directly
    const { getPortalLoginUrl } = await import('./endpoints');
    writeAuthRendererLog('info', 'using fallback portal login URL');
    return getPortalLoginUrl();
  }

  /**
   * Handle OAuth callback with auth code.
   */
  async handleCallback(code: string): Promise<boolean> {
    writeAuthRendererLog('info', 'received login callback; starting token exchange');
    try {
      const result = await window.electron.auth.exchange(code);
      if (result.success) {
        writeAuthRendererLog('info', 'login callback exchange succeeded');
        const canContinueLogin = await this.loadServerModels();
        if (!canContinueLogin) {
          return false;
        }
        store.dispatch(setLoggedIn({ user: result.user, quota: result.quota }));
        void this.fetchProfileSummary();
        this.refreshQuota();
        // 登录是账号切换的入口：把 Redux 里可能残留的上一个账号的会话清掉再重拉。
        // （门户通道的登录态由主进程落 auth_user，这里只需要重拉，不需要再写 user_config）
        await this.completeAccountSwitch();
        return true;
      }
      writeAuthRendererLog('warn', 'login callback exchange was rejected');
    } catch (e) {
      writeAuthRendererLog('warn', 'login callback exchange failed', e);
    }
    return false;
  }

  /**
   * Refresh the full auth snapshot from persisted tokens.
   */
  async refreshAuthState(
    options: {
      clearOnFailure?: boolean;
      reportLifecycle?: boolean;
    } = {},
  ): Promise<AuthStateRefreshResult> {
    try {
      const result = await window.electron.auth.getUser();
      if (result.success && result.user) {
        store.dispatch(setLoggedIn({ user: result.user, quota: result.quota }));
        await this.loadServerModels();
        void this.fetchProfileSummary();
        if (options.reportLifecycle) {
          reportAuthLifecycleEvent({
            eventType: AuthLifecycleEventType.Restore,
            outcome: AuthSessionStatus.Authenticated,
          });
        }
        return { isLoggedIn: true, user: result.user, quota: result.quota ?? null };
      }

      const status = result.status ?? (
        result.hasCredentials
          ? AuthSessionStatus.TemporarilyUnavailable
          : AuthSessionStatus.Unauthenticated
      );
      if (options.reportLifecycle) {
        reportAuthLifecycleEvent({
          eventType: AuthLifecycleEventType.Restore,
          outcome: status,
        });
      }

      if (status === AuthSessionStatus.TemporarilyUnavailable) {
        store.dispatch(setAuthTemporarilyUnavailable({
          hasCredentials: result.hasCredentials === true,
          cachedUser: result.cachedUser ?? null,
        }));
      } else if (status === AuthSessionStatus.Expired) {
        await this.applyLoggedOutState(true);
      } else if (options.clearOnFailure) {
        await this.applyLoggedOutState(false);
      }
    } catch {
      store.dispatch(setAuthTemporarilyUnavailable({
        hasCredentials: store.getState().auth.isLoggedIn,
      }));
      if (options.reportLifecycle) {
        reportAuthLifecycleEvent({
          eventType: AuthLifecycleEventType.Restore,
          outcome: AuthSessionStatus.TemporarilyUnavailable,
        });
      }
    }

    const current = store.getState().auth;
    return {
      isLoggedIn: current.isLoggedIn,
      user: current.user,
      quota: current.quota,
    };
  }

  /**
   * Logout.
   */
  async logout() {
    console.log('[AuthService] logout called');
    try {
      // 获取保存的 token
      const userConfig = await localStore.getItem<{ isLoggedIn: boolean; userInfo: UserInfo | null }>(USER_CONFIG_KEY);
      const token = userConfig?.userInfo?.token;

      const { getLogoutUrl } = await import('./endpoints');
      const url = getLogoutUrl();
      console.log('[AuthService] Request URL:', url);

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'tenant-id': '1',
      };

      // 如果有 token，添加到请求头
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const response = await window.electron.api.fetch({
        url,
        method: 'POST',
        headers,
      });


      const data = response.data as LogoutResponse;
      console.log('[AuthService] Parsed data:', data);
    } catch (error) {
      console.error('[AuthService] logout error:', error);
    }

    // 断开 WebSocket 连接
    console.log('[AuthService] Disconnecting WebSocket...');
    websocketService.disconnect();
    
    // 清理本地状态
    this.clearCountdown();
    this.clearUserFromConfig();
    await this.clearNewapiConfig();
    
    // 清除 sqliteStore 中的 auth_tokens
    console.log('[AuthService] Clearing auth tokens from sqliteStore...');
    await window.electron.store.set('auth_tokens', null);
    console.log('[AuthService] Auth tokens cleared');

    // 调用原有的 Electron logout 方法
    await window.electron.auth.logout();
    
    // 更新 Redux 状态
    const { logout: logoutAction } = await import('../store/slices/loginSlice');
    store.dispatch(logoutAction());
    await this.applyLoggedOutState(false);
  }

  /**
   * 检查登录状态
   */
  async checkLoginStatus(): Promise<UserInfo | null> {
    return await this.getUserFromConfig();
  }

  /**
   * 校验用户信息是否完整（包含所有必需字段）
   */
  private validateUserInfo(userInfo: UserInfo | null): boolean {
    if (!userInfo) {
      return false;
    }

    // 必需字段列表
    const requiredFields: (keyof UserInfo)[] = [
      'id',
      'phone',
      'token',
      'refreshToken',
      'deptId', // 新增的必需字段
    ];

    // 检查所有必需字段是否存在且不为空
    for (const field of requiredFields) {
      const value = userInfo[field];
      if (value === undefined || value === null || value === '') {
        console.warn(`[AuthService] 缺少必需字段: ${String(field)}`);
        return false;
      }
    }

    return true;
  }

  /**
   * 检查用户信息是否需要更新（显示字段）
   */
  private needsUserInfoUpdate(userInfo: UserInfo | null): boolean {
    if (!userInfo) {
      return false;
    }

    // 检查显示相关字段是否缺失
    const displayFields = ['userName', 'role', 'enterpriseName'];
    
    for (const field of displayFields) {
      const value = userInfo[field as keyof UserInfo];
      if (!value || value === '') {
        console.log(`[AuthService] 缺少显示字段: ${field}`);
        return true;
      }
    }

    return false;
  }

  /**
   * 获取缺失的字段列表（用于调试）
   */
  private getMissingFields(userInfo: UserInfo | null): string[] {
    if (!userInfo) {
      return ['userInfo is null'];
    }

    const requiredFields: (keyof UserInfo)[] = ['id', 'phone', 'token', 'refreshToken', 'deptId'];
    const missing: string[] = [];

    for (const field of requiredFields) {
      const value = userInfo[field];
      if (value === undefined || value === null || value === '') {
        missing.push(String(field));
      }
    }

    return missing;
  }

  /**
   * 强制登出并清理所有状态（用于参数校验失败或 401 错误）
   */
  async forceLogout(reason: string = '登录已过期，请重新登录') {
    console.log('[AuthService] Force logout:', reason);
    
    // 断开 WebSocket 连接
    websocketService.disconnect();
    
    // 清理本地状态
    this.clearCountdown();
    this.clearUserFromConfig();
    await this.clearNewapiConfig();
    
    // 清除 sqliteStore 中的 auth_tokens
    await window.electron.store.set('auth_tokens', null);
    
    // 调用原有的 Electron logout 方法
    await window.electron.auth.logout();
    
    // 更新 Redux 状态
    const { logout: logoutAction } = await import('../store/slices/loginSlice');
    store.dispatch(logoutAction());
    store.dispatch(setLoggedOut());
    store.dispatch(clearServerModels());

    // 显示提示信息
    console.warn('[AuthService] 用户已被强制登出:', reason);
    
    // 触发全局 Toast 提示
    window.dispatchEvent(new CustomEvent('app:showToast', { detail: reason }));
  }

  // ==================== 私有方法 ====================

  /**
   * 写入本地登录态。返回 Promise 以便调用方等待落盘 —— 主进程按 kv 里的当前账号
   * 过滤会话与记忆，不等落盘就重拉列表会读到上一个账号的空结果。
   * 不 await 的旧调用点行为不变（写失败依旧只记日志，不打断登录流程）。
   */
  async saveUserToConfig(user: UserInfo): Promise<void> {
    try {
      await localStore.setItem(USER_CONFIG_KEY, {
        isLoggedIn: true,
        userInfo: user,
      });
    } catch (error) {
      console.error('Failed to save user to config:', error);
    }
  }

  private clearUserFromConfig(): void {
    try {
      localStore.setItem(USER_CONFIG_KEY, {
        isLoggedIn: false,
        userInfo: null,
      });
    } catch (error) {
      console.error('Failed to clear user from config:', error);
    }
  }

  // ==================== Newapi 配置管理 ====================

  async saveNewapiConfig(config: NewapiConfig): Promise<void> {
    try {
      console.log('[AuthService] Saving newapi config:', config);
      // 保存到前端 localStore
      await localStore.setItem(NEWAPI_CONFIG_KEY, config);
      // 同时保存到后端 sqliteStore，供 OpenClaw 配置同步使用
      await window.electron.store.set('newapi_config', config);
      console.log('[AuthService] Newapi config saved successfully to both stores');
    } catch (error) {
      console.error('[AuthService] Failed to save newapi config:', error);
    }
  }

  async getNewapiConfig(): Promise<NewapiConfig | null> {
    try {
      const config = await localStore.getItem<NewapiConfig>(NEWAPI_CONFIG_KEY);
      // console.log('[AuthService] Retrieved newapi config:', config);
      return config;
    } catch (error) {
      console.error('[AuthService] Failed to get newapi config:', error);
      return null;
    }
  }

  async clearNewapiConfig(): Promise<void> {
    try {
      console.log('[AuthService] Clearing newapi config');
      await localStore.removeItem(NEWAPI_CONFIG_KEY);
      // ⚠️ 主进程那份必须一起删。
      //
      // saveNewapiConfig 是**双写**（上面 :952 同时写 localStore 与 sqlite），登出
      // 只删 localStore 那份等于没删：主进程的 token proxy 在 NewAPI 模式下是直接拿
      // 这份 apiKey 当上游 key 的（openclawTokenProxy.ts:498-503），它会一直活到下
      // 次登录把它覆盖 —— 换账号、或新账号没重新下发 newapi 配置时，代理会拿上一个
      // 账号的 key 打上游。
      await window.electron.store.remove('newapi_config');
      console.log('[AuthService] Newapi config cleared (local + main-process store)');
    } catch (error) {
      console.error('[AuthService] Failed to clear newapi config:', error);
    }
  }

  private async getUserFromConfig(): Promise<UserInfo | null> {
    try {
      const userConfig = await localStore.getItem<{ isLoggedIn: boolean; userInfo: UserInfo | null }>(USER_CONFIG_KEY);
      if (userConfig && userConfig.isLoggedIn && userConfig.userInfo) {
        return userConfig.userInfo;
      }
      return null;
    } catch (error) {
      console.error('Failed to get user from config:', error);
      return null;
    }
  }

  /**
   * 刷新 access token
   * 使用 refreshToken 获取新的 accessToken
   */
  async refreshAccessToken(): Promise<{ success: boolean; newToken?: string; message?: string }> {
    console.log('[AuthService] refreshAccessToken called');
    
    try {
      // 从本地配置获取 refreshToken
      const userConfig = await localStore.getItem<{ isLoggedIn: boolean; userInfo: UserInfo | null }>(USER_CONFIG_KEY);
      
      if (!userConfig || !userConfig.userInfo || !userConfig.userInfo.refreshToken) {
        console.error('[AuthService] No refreshToken available');
        return {
          success: false,
          message: 'No refresh token available',
        };
      }

      // const refreshToken = userConfig.userInfo.refreshToken;
      
      // TODO: 调用后端的 token 刷新接口
      // 这里需要后端提供一个刷新接口，例如:
      // POST /api/auth/refresh
      // Body: { refreshToken: string }
      // Response: { accessToken: string, refreshToken: string, expiresTime: string }
      
      // 目前暂时返回失败，让用户重新登录
      console.warn('[AuthService] Token refresh endpoint not implemented yet');
      return {
        success: false,
        message: 'Token refresh not implemented',
      };
      
      // 刷新成功后的处理逻辑（供将来使用）：
      // 1. 更新 userInfo 中的 token 和 refreshToken
      // 2. 保存到 localStore
      // 3. 保存到 sqliteStore
      // 4. 重新连接 WebSocket
      // 5. 更新 Redux store
      
    } catch (error) {
      console.error('[AuthService] refreshAccessToken error:', error);
      return {
        success: false,
        message: 'Network error',
      };
    }
  }

  /**
   * Refresh quota information.
   */
  async refreshQuota() {
    try {
      const result = await window.electron.auth.getQuota();
      if (result.success) {
        store.dispatch(updateQuota(result.quota));
      }
    } catch {
      // ignore
    }
  }

  /**
   * Check quota and enterprise quota availability.
   * Returns a boolean "enterpriseQuotaAvailable" compatible with
   * EnterpriseQuotaPrompt, and "success" reflects whether the underlying
   * quota refresh completed.
   */
  async checkQuota(): Promise<{ success: boolean; enterpriseQuotaAvailable: boolean }> {
    try {
      await this.refreshQuota();
      void this.loadServerModels();
      await this.fetchProfileSummary();
      const enterpriseContext = store.getState().enterpriseAccount?.context;
      const enterpriseQuotaAvailable = (
        !enterpriseContext
        || enterpriseContext.quotaStatus.available !== false
      );
      return { success: true, enterpriseQuotaAvailable };
    } catch {
      return { success: false, enterpriseQuotaAvailable: false };
    }
  }

  /**
   * Fetch profile summary (credits breakdown).
   */
  async fetchProfileSummary() {
    try {
      const result = await window.electron.auth.getProfileSummary();
      if (result.success && result.data) {
        store.dispatch(setProfileSummary(result.data));
      }
    } catch {
      // ignore
    }
  }

  async claimCreditsFinalReward(campaignCode: string) {
    const result = await window.electron.auth.claimCreditsFinalReward(campaignCode);
    if (!result.success || !result.data) {
      throw new Error(result.error || 'Claim failed');
    }
    await Promise.all([this.refreshQuota(), this.fetchProfileSummary()]);
    return result.data;
  }

  /**
   * Get current access token (for proxy API calls).
   */
  getAccessToken(): string | null {
    try {
      const state = store.getState();
      // 从 Redux store 获取（SMS 登录的 token）
      const loginState = state.login;
      
      console.log('[AuthService] getAccessToken - loginState:', {
        isLoggedIn: loginState?.isLoggedIn,
        hasUserInfo: !!loginState?.userInfo,
        hasToken: !!loginState?.userInfo?.token,
        tokenPreview: loginState?.userInfo?.token ? `${loginState.userInfo.token.substring(0, 20)}...` : 'null'
      });
      
      if (loginState?.isLoggedIn && loginState?.userInfo?.token) {
        return loginState.userInfo.token;
      }
      
      return null;
    } catch (error) {
      console.error('[AuthService] Failed to get access token:', error);
      return null;
    }
  }

  /**
   * Get current user info.
   */
  getUserInfo(): UserInfo | null {
    try {
      const state = store.getState();
      const loginState = state.login;
      if (loginState?.isLoggedIn && loginState?.userInfo) {
        return loginState.userInfo;
      }
      return null;
    } catch (error) {
      console.error('[AuthService] Failed to get user info:', error);
      return null;
    }
  }

  destroy() {
    this.unsubCallback?.();
    this.unsubCallback = null;
    this.unsubLifecycleEvent?.();
    this.unsubLifecycleEvent = null;
    this.unsubQuotaChanged?.();
    this.unsubQuotaChanged = null;
    this.unsubSessionChanged?.();
    this.unsubSessionChanged = null;
    this.unsubWindowState?.();
    this.unsubWindowState = null;
    if (this.handleModelListUpdateBound) {
      websocketService.off('model-list-update', this.handleModelListUpdateBound);
      this.handleModelListUpdateBound = null;
    }
  }

  private async handleSessionChanged(event: AuthSessionChangedEvent): Promise<void> {
    if (event.status !== AuthSessionStatus.Expired) return;
    writeAuthRendererLog('warn', `login session expired (${event.reason})`);
    const cleanup = this.applyLoggedOutState(true);
    window.dispatchEvent(new CustomEvent('app:showToast', {
      detail: i18nService.t('coworkErrorNextWorkLoginExpired'),
    }));
    await cleanup;
  }

  private async applyLoggedOutState(expired: boolean): Promise<void> {
    const targetStatus = expired
      ? AuthSessionStatus.Expired
      : AuthSessionStatus.Unauthenticated;
    const current = store.getState().auth;
    if (
      !current.isLoggedIn
      && !current.isLoading
      && current.sessionStatus === targetStatus
    ) {
      return;
    }

    store.dispatch(expired ? setAuthExpired() : setLoggedOut());
    store.dispatch(clearServerModels());
    await this.loadPublicPricingCatalogModels();
    await this.resetCoworkViewForAccountChange();
  }

  /**
   * 账号变化后重置本地的会话视图。
   *
   * 主进程从这一版起按账号过滤会话与长期记忆，但 Redux 里还留着上一个账号的条目：
   * 不主动清空再重拉的话，侧边栏与主对话区会继续显示别人的会话（退出登录后换账号
   * 数据"没隔离"的现场观感就是这么来的）。
   *
   * 只清 sessions 与 currentSessionId 是不够的，2026-09-25 现场：A 账号对话欠费报错、
   * 换登录 B 之后界面上仍摆着 A 那条报错。两个漏点：
   *   1. `setCurrentSessionId(null)` 只清 id、不动 `currentSession`，而消息全挂在
   *      `currentSession.messages` 上 —— 主对话区照旧渲染上一个账号的对话内容。
   *   2. 没有让在途的 `loadSession` 失效，切换前发出的那一次返回后会把 A 的会话
   *      重新塞回 `currentSession`（异步竞态，观感是"清过了又回来"）。
   * 两件事 `coworkService.clearSession()` 都做了（clearCurrentSession + bump
   * latestLoadSessionRequestId），所以清会话一律走它，不要在这里自己 dispatch。
   *
   * `pendingPermissions` 是全局数组（不按 sessionId 索引），不清会把 A 的审批卡片
   * 浮在 B 的界面上，B 一点"允许"就替 A 批了 —— 一并清掉。
   * 以后新增会话态字段时，先判断它会不会把上一个账号的东西渲染出来，会就加进这里。
   *
   * 这里清的是**内存视图，不删任何落库数据**：A 的会话照旧按 owner_account_key
   * 存在库里，A 回来登录一样能看到自己的历史。
   *
   * coworkService 走动态 import，避免 authService ↔ coworkService 的循环依赖。
   */
  private async resetCoworkViewForAccountChange(): Promise<void> {
    store.dispatch(setSessions([]));
    store.dispatch(clearPendingPermissions());
    try {
      const { coworkService } = await import('./cowork');
      coworkService.clearSession();
      await coworkService.loadSessions();
    } catch (error) {
      console.warn('[AuthService] failed to reload cowork sessions after account change:', error);
    }
  }

  /**
   * 登录成功后的账号收敛入口 —— **所有登录通道都必须调这里**。
   *
   * 登出时列表已经被清空（applyLoggedOutState），这里不重拉的话，登录后侧边栏
   * 会一直空着直到下次冷启动，现场观感就是"重新登录后历史记录不见了"。
   * 2026-09-25 的现场：短信/多企业登录（LoginView 两条出口）漏了这一步，只有
   * 门户 OAuth 回调（handleCallback）调过，所以走短信登录的用户切账号后看不到历史。
   *
   * 必须先 await 登录态落盘再重拉：主进程是按 kv 里的当前账号过滤会话的，
   * 落盘完成前重拉会读到上一个账号（或未登录时 'local'）的空结果。
   */
  async completeAccountSwitch(user?: UserInfo | null): Promise<void> {
    if (user) {
      await this.saveUserToConfig(user);
    }
    await this.resetCoworkViewForAccountChange();
  }

  /**
   * Load available models from server and dispatch to store.
   * @param accessToken - Optional access token to use (for login flow before Redux state is updated)
   */
  private async loadServerModels(
    _accessToken?: string,
    options: { force?: boolean } = {},
  ): Promise<boolean> {
    try {
      const modelsResult = await window.electron.auth.getModels({ force: options.force === true });
      if (!modelsResult.success) {
        if (modelsResult.error === 'MISSING_DEPT_ID') {
          await this.forceLogout('登录信息不完整，请重新登录');
          return false;
        } else if (modelsResult.error === 'OPENCLAW_CONFIG_SYNC_FAILED') {
          console.warn('[AuthService] NextWork 模型配置同步失败，暂不进入主界面');
          return false;
        }
        // 服务端模型列表接口偶发超时/失败（如 test 环境 modellist 15s 无响应）。
        // 会话本身已通过 WebSocket/登录态校验，模型列表属于非关键元数据，失败时
        // 不应把已恢复的登录态打回登录页：降级保留本地已有模型继续登录。
        console.warn('[AuthService] 服务端模型列表加载失败，降级使用已有模型继续登录', modelsResult.error ?? 'unknown');
        void this.loadPublicPricingCatalogModels();
        return true;
      }

      const models = mapAvailableServerModelsToModels(modelsResult.models ?? []);
      
      if (canEnterAppAfterModelSync(modelsResult)) {
        store.dispatch(setServerModels(models));
        console.log('[AuthService] Loaded', models.length, 'models from auth:getModels');
      } else {
        console.warn('[AuthService] Model loading returned no usable models; login cannot continue');
        return false;
      }
      return true;
    } catch (error) {
      console.error('[AuthService] Failed to load server models:', error);
      // 如果是 UNAUTHORIZED 错误，说明已经触发了强制登出，不需要额外处理
      if (error instanceof Error && error.message === 'UNAUTHORIZED') {
        console.log('[AuthService] 401 错误已由 apiClient 处理，用户将被重定向到登录页');
        return false;
      }
      return false;
    }
  }

  /**
   * 强制刷新服务端模型清单（auth:getModels）—— 绕开主进程那份 60s TTL 缓存。
   *
   * ⚠️ 改这块之前先把这段读完（这块被来回改过多次，每次都是单点决定 force /
   * 不 force，没人看全局，结果按下葫芦浮起瓢）。
   *
   * `force` 这个字段的代价**不是**「多打一次网络请求」这么简单。主进程拿到一份
   * 新清单后会走 updateServerModelMetadata → F2-F6 判定；一旦判出模型集合真的变了，
   * 就会重写 openclaw.json 并让引擎 reload 运行时 —— **而引擎 reload 会作废正在跑
   * 的那一轮**，界面报「模型运行时刚随配置或插件更新重新加载，本次运行已取消」
   * （2026-09-28 实机：定时任务刚起跑就撞上 reload，整轮白跑。该文案同日已改写成
   * 「刚更新了配置或插件，AI 引擎重启了一下，这一轮被中断。稍后会自动重试，无需
   * 操作。」，上面引的是当时的原文，段落说明见 i18n.ts）。
   *
   * 判据只有一条：**这个调用点是不是「后台改了模型」的权威信号**。
   *   - 是 → force。目前只有两处：WS 的 model-list-update 推送（见
   *     handleModelListUpdateBound），以及定时任务 preflight / 任务编辑表单 /
   *     诊断这些要「当下裁决」的显式动作。
   *   - 否 → 不 force，吃 TTL 缓存。配额变化、窗口聚焦、登录/恢复路径都属于这类
   *     —— 它们只说明「用户回来了 / 额度变了」，不说明「模型变了」。对它 force
   *     等于拿一次引擎重载赌运气，而赌输的代价是打断用户正在跑的任务。
   *
   * ⚠️ 2026-09-28 踩过的坑（别再犯）：把配额变化和窗口聚焦也改成 force，9 分钟里
   * 打了 16 次平台接口、触发 6 次配置同步、引擎连着重载十几次，正在跑的定时任务
   * 全被作废。**这两处不要再加 force。**
   */
  async refreshServerModels(): Promise<boolean> {
    this.lastRefreshTime = Date.now();
    // force：这条路径要的是「当下」的裁决（定时任务 preflight、任务编辑表单、
    // 诊断），不能吃主进程那份 60s TTL 的清单缓存。
    return this.loadServerModels(undefined, { force: true });
  }

  /**
   * Load public pricing catalog models for unauthenticated read-only display.
   */
  private async loadPublicPricingCatalogModels() {
    try {
      const catalogResult = await window.electron.auth.getPricingCatalog();
      if (!catalogResult.success || !catalogResult.textModels) {
        return;
      }
      const serverModels = mapPricingCatalogToPublicServerModels({
        textModels: catalogResult.textModels,
      });
      store.dispatch(setServerModels(serverModels));
    } catch {
      // ignore - public catalog is optional
    }
  }

  /**
   * 公共方法：手动触发模型加载（用于登录成功后）
   */
  async triggerModelLoad() {
    await this.loadServerModels();
  }

  // ==================== SMS Login Methods ====================
  
  private countdownInterval: number | null = null;

  /**
   * 发送短信验证码
   */
  async sendCode(phone: string, captchaVerification: string = ''): Promise<{ success: boolean; message: string; expireSeconds?: number }> {
    console.log('[AuthService] sendCode called with phone:', phone);
    try {
      // 该接口无需携带 token，先清除缓存的 token，避免被网关自动注入 Authorization 导致报错
      await window.electron.store.set('auth_tokens', null);

      const { getSendSmsCodeUrl } = await import('./endpoints');
      const url = getSendSmsCodeUrl();
      console.log('[AuthService] Request URL:', url);

      const response = await window.electron.api.fetch({
        url,
        method: 'POST',
        noAuth: true,
        timeoutMs: 15_000,
        headers: {
          'Content-Type': 'application/json',
          'tenant-id': '1',
        },
        body: JSON.stringify({
          captchaVerification,
          mobile: phone,
          scene: 21,
        }),
      });

      console.log('[AuthService] Response received:', response);

      // 处理网络错误（data 为 null 或 response 不成功）
      if (!response.ok || !response.data) {
        console.log('[AuthService] Network error or empty response, status:', response.status);
        return {
          success: false,
          message: '网络连接失败，请检查网络后重试',
        };
      }

      const data = response.data as { code: number; msg: string; data: boolean };
      console.log('[AuthService] Parsed data:', data);

      if (data.code === 0 && data.data === true) {
        console.log('[AuthService] Send code success');
        return {
          success: true,
          message: '验证码已发送',
          expireSeconds: 60,
        };
      } else {
        console.log('[AuthService] Send code failed:', data.msg);
        return {
          success: false,
          message: data.msg || '发送验证码失败',
        };
      }
    } catch (error) {
      console.error('[AuthService] sendCode error:', error);
      return {
        success: false,
        message: '网络错误，请稍后重试',
      };
    }
  }

  /**
   * 手机号验证码登录（多企业版本）
   * @param phone 手机号
   * @param code 验证码
   */
  async smsLoginMultiEnterprise(
    phone: string, 
    code: string
  ): Promise<{ 
    success: boolean; 
    message: string; 
    nextAction?: 'direct_login' | 'select_enterprise';
    user?: UserInfo;
    token?: string;
    preLoginToken?: string;
    enterprises?: EnterpriseIdentity[];
  }> {
    console.log('[AuthService] smsLoginMultiEnterprise called with phone:', phone, 'code:', code);
    
    try {
      const { getSmsLoginUrl } = await import('./endpoints');
      const url = getSmsLoginUrl();
      console.log('[AuthService] Request URL:', url);

      const response = await window.electron.api.fetch({
        url,
        method: 'POST',
        noAuth: true,
        // 登录链路必须限时：main 侧 fetch 在读 body 阶段可能僵死（body 流既不结束也
        // 不报错），不限时会让按钮永远停在「登录中...」。与 sendCode 保持同一个值。
        timeoutMs: 15_000,
        headers: {
          'Content-Type': 'application/json',
          'tenant-id': '1',
        },
        body: JSON.stringify({
          mobile: phone,
          code: code,
          loginChannel: '3', // 多企业登录渠道
        }),
      });

      console.log('[AuthService] ========== SMS Login Response ==========');
      console.log('[AuthService] HTTP Status:', response.status);
      console.log('[AuthService] Response OK:', response.ok);
      console.log('[AuthService] Full Response Data:', JSON.stringify(response.data, null, 2));
      console.log('[AuthService] ==========================================');

      // 处理网络错误（data 为 null 或 response 不成功）
      if (!response.ok || !response.data) {
        console.log('[AuthService] Network error or empty response');
        return {
          success: false,
          message: describeFetchFailure(response),
        };
      }

      const data = response.data as {
        code: number;
        msg: string;
        data: MultiEnterpriseSmsLoginData | null
      };

      console.log('[AuthService] Parsed Response Code:', data.code);
      console.log('[AuthService] Parsed Response Msg:', data.msg);
      console.log('[AuthService] Parsed Response Data:', JSON.stringify(data.data, null, 2));

      if (data.code === 0 && data.data) {
        const loginData = data.data;
        
        console.log('[AuthService] ========== Login Data Details ==========');
        console.log('[AuthService] userId:', loginData.userId);
        console.log('[AuthService] accessToken:', loginData.accessToken ? `${loginData.accessToken.substring(0, 20)}...` : 'null');
        console.log('[AuthService] refreshToken:', loginData.refreshToken ? `${loginData.refreshToken.substring(0, 20)}...` : 'null');
        console.log('[AuthService] expiresTime:', loginData.expiresTime);
        console.log('[AuthService] nextAction:', loginData.nextAction);
        console.log('[AuthService] preLoginToken:', loginData.preLoginToken ? `${loginData.preLoginToken.substring(0, 20)}...` : 'null');
        console.log('[AuthService] enterprises count:', loginData.enterprises ? loginData.enterprises.length : 0);
        if (loginData.enterprises && loginData.enterprises.length > 0) {
          console.log('[AuthService] enterprises:', JSON.stringify(loginData.enterprises, null, 2));
        }
        console.log('[AuthService] ==========================================');
        
        // 判断 nextAction
        if (loginData.nextAction === 'select_enterprise') {
          // 需要选择企业
          console.log('[AuthService] 需要选择企业');
          return {
            success: true,
            message: '请选择企业',
            nextAction: 'select_enterprise',
            preLoginToken: loginData.preLoginToken!,
            enterprises: loginData.enterprises!,
          };
        } else {
          // 直接登录成功（单企业）
          console.log('[AuthService] 直接登录成功');
          
          const user: UserInfo = {
            id: String(loginData.userId),
            phone: phone,
            nickname: `用户${phone.slice(-4)}`,
            token: loginData.accessToken!,
            refreshToken: loginData.refreshToken!,
            expiresTime: loginData.expiresTime!,
          };
          
          // 保存用户信息
          this.saveUserToConfig(user);
          
          // 保存 token 到 sqliteStore
          await window.electron.store.set('auth_tokens', {
            accessToken: user.token,
            refreshToken: user.refreshToken,
          });
          
          // 🔥 初始化 WebSocket 连接（登录成功后立即连接）
          console.log('[AuthService] Initializing WebSocket connection with new token...');
          websocketService.disconnect(); // 先断开旧连接（如果存在）
          websocketService.connect(loginData.accessToken!);
          
          // 获取 newapi 配置（包括 deptId）
          console.log('[AuthService] Fetching newapi config for direct login...');
          const newapiConfig = await this.getUserNewapiConfig(loginData.userId!, loginData.accessToken!);
          console.log('[AuthService] Newapi config result:', newapiConfig);
          
          if (newapiConfig.success && newapiConfig.deptId) {
            user.deptId = String(newapiConfig.deptId);
            
            // 🔥 更新用户昵称和企业名称（使用后端返回的真实数据）
            if (newapiConfig.nickname) {
              user.nickname = newapiConfig.nickname;
              user.userName = newapiConfig.nickname;
              console.log('[AuthService] Updated nickname:', newapiConfig.nickname);
            }
            if (newapiConfig.enterpriseName) {
              user.enterpriseName = newapiConfig.enterpriseName;
              console.log('[AuthService] Updated enterpriseName:', newapiConfig.enterpriseName);
            }
            // 🔥 更新用户角色（从 /admin-api/system/user/get 接口获取）
            if (newapiConfig.role) {
              user.role = newapiConfig.role;
              user.roleId = newapiConfig.roleId;
              console.log('[AuthService] Updated role from user/get:', newapiConfig.role);
            } else {
              console.warn('[AuthService] Role not found in user/get response, defaulting to 普通角色');
              user.role = getEnterpriseRoleDisplayLabel(undefined);
              user.roleId = undefined;
            }
            
            // 🔥 保存 NewAPI 配置（对话功能必需）
            if (newapiConfig.apiKey && newapiConfig.apiUrl) {
              console.log('[AuthService] Newapi config available, saving...');
              await this.saveNewapiConfig({
                apiKey: newapiConfig.apiKey,
                apiUrl: newapiConfig.apiUrl,
              });
              console.log('[AuthService] Newapi config saved successfully');
            } else {
              console.log('[AuthService] Newapi config incomplete - apiKey:', !!newapiConfig.apiKey, 'apiUrl:', !!newapiConfig.apiUrl);
            }
            
            // 获取企业余额
            const balanceResult = await this.getEnterpriseBalance(newapiConfig.deptId, loginData.accessToken!);
            if (balanceResult.success && balanceResult.balance !== undefined) {
              user.computeBalance = balanceResult.balance;
              console.log('[AuthService] 企业余额:', balanceResult.balance);
            }
            
            this.saveUserToConfig(user);
          }
          
          // 🔥 加载服务器模型列表（传入token，避免依赖Redux状态）
          const canContinueLogin = await this.loadServerModels(loginData.accessToken!);
          if (!canContinueLogin) {
            return {
              success: false,
              message: '模型配置同步失败，请稍后重试',
            };
          }
          
          return {
            success: true,
            message: '登录成功',
            nextAction: 'direct_login',
            user: user,
            token: user.token,
          };
        }
      } else {
        console.log('[AuthService] Login failed:', data.msg);
        return {
          success: false,
          message: data.msg || '登录失败',
        };
      }
    } catch (error) {
      console.error('[AuthService] smsLoginMultiEnterprise error:', error);
      return {
        success: false,
        message: '网络错误，请稍后重试',
      };
    }
  }

  /**
   * 确认选择企业（多企业登录第二步）
   * @param preLoginToken 预登录 token
   * @param deptId 选择的企业 ID
   */
  async confirmEnterpriseSelection(
    preLoginToken: string,
    deptId: number
  ): Promise<{ 
    success: boolean; 
    message: string; 
    user?: UserInfo;
    token?: string;
  }> {
    console.log('[AuthService] confirmEnterpriseSelection called with deptId:', deptId);
    
    try {
      const { getSmsLoginConfirmUrl } = await import('./endpoints');
      const url = getSmsLoginConfirmUrl();
      console.log('[AuthService] Confirm URL:', url);

      const response = await window.electron.api.fetch({
        url,
        method: 'POST',
        noAuth: true,
        // 同 smsLogin：企业确认这一步也在登录链上，必须限时，不能让 UI 无限转圈。
        timeoutMs: 15_000,
        headers: {
          'Content-Type': 'application/json',
          'tenant-id': '1',
        },
        body: JSON.stringify({
          preLoginToken: preLoginToken,
          deptId: deptId,
        }),
      });

      // 处理网络错误（data 为 null 或 response 不成功）
      if (!response.ok || !response.data) {
        console.log('[AuthService] Network error or empty response');
        return {
          success: false,
          message: describeFetchFailure(response),
        };
      }

      const data = response.data as {
        code: number;
        msg: string;
        data: LoginConfirmData | null
      };

      if (data.code === 0 && data.data) {
        console.log('[AuthService] 企业选择确认成功');
        
        const user: UserInfo = {
          id: String(data.data.userId),
          phone: '', // 由 LoginView 补充
          nickname: '', // 由 LoginView 补充
          userName: '', // 由 LoginView 补充
          token: data.data.accessToken,
          refreshToken: data.data.refreshToken,
          expiresTime: data.data.expiresTime,
          deptId: String(deptId),
          enterpriseId: deptId,
        };

        // 保存 token 到 sqliteStore。
        //
        // ⚠️ 必须早于下面的 saveNewapiConfig，不能像以前那样放在函数末尾。
        // saveNewapiConfig 会写 sqlite 的 `newapi_config`，主进程据此触发一次
        // syncOpenClawConfig（main.ts 的 store:set handler）；而引擎侧
        // `models.providers["lobsterai-server"].apiKey` 正是从 auth_tokens /
        // newapi_config 解析出来的（claudeSettings.ts 的 tryLobsteraiServerFallback，
        // 第一道门槛就是 `if (!tokens?.accessToken) return null`）。顺序反了的话，
        // 这次 sync 在凭证落地之前跑，会判定「无可用模型」而落到 writeMinimalConfig
        // —— 它**刻意不保留 models 段**（openclawConfigSync.ts:5224 的注释），
        // 引擎侧 providers 被整段抹掉；随后引擎一重启就报
        // `No API key found for provider "lobsterai-server"`。
        // 2026-10-14 现场：16:48:00 登出 → 16:48:09 本函数确认企业（sync 读到
        // hasTokens:false，日志原样）→ 16:48:09.32 才写 auth_tokens（此后无任何
        // sync）→ 16:48:10 引擎重启 → 16:48:30 用户发消息即失败。
        // 另外三条登录路径（smsLogin / smsLoginMultiEnterprise 直登 / 单企业）
        // 都是先写 auth_tokens 再 saveNewapiConfig，这里对齐它们。
        await window.electron.store.set('auth_tokens', {
          accessToken: user.token,
          refreshToken: user.refreshToken,
        });

        // 获取企业余额
        const balanceResult = await this.getEnterpriseBalance(deptId, data.data.accessToken);
        if (balanceResult.success && balanceResult.balance !== undefined) {
          user.computeBalance = balanceResult.balance;
          console.log('[AuthService] 企业余额:', balanceResult.balance);
        }
        
        // 🔥 获取 newapi 配置（对话功能必需）
        console.log('[AuthService] Fetching newapi config...');
        const newapiConfig = await this.getUserNewapiConfig(data.data.userId, data.data.accessToken);
        console.log('[AuthService] Newapi config result:', newapiConfig);
        
        if (newapiConfig.success) {
          // 只有当 apiKey 和 apiUrl 都有值时才保存配置
          if (newapiConfig.apiKey && newapiConfig.apiUrl) {
            console.log('[AuthService] Newapi config available, saving...');
            await this.saveNewapiConfig({
              apiKey: newapiConfig.apiKey,
              apiUrl: newapiConfig.apiUrl,
            });
            console.log('[AuthService] Newapi config saved successfully');
          } else {
            console.log('[AuthService] Newapi config incomplete - apiKey:', !!newapiConfig.apiKey, 'apiUrl:', !!newapiConfig.apiUrl);
          }
        } else {
          console.log('[AuthService] Failed to get newapi config:', newapiConfig.message);
        }
        
        // 注意：此处返回的 user 对象会在 LoginView 中补充完整信息后再保存
        // 所以这里不立即保存到 config，而是返回给调用方
        //（auth_tokens 已在上面写入，见那段注释说明为什么必须早于 saveNewapiConfig）

        return {
          success: true,
          message: '登录成功',
          user: user,
          token: user.token,
        };
      } else {
        console.log('[AuthService] Confirm failed, code:', data.code, 'msg:', data.msg);
        
        // 检查是否是 token 过期错误（错误码 1_002_000_016）
        const isTokenExpired = data.msg && (
          data.msg.includes('1_002_000_016') ||
          data.msg.includes('token') ||
          data.msg.includes('过期') ||
          data.msg.includes('失效')
        );
        
        return {
          success: false,
          message: data.msg || '确认失败',
          // 添加一个标记表示是否需要重新登录
          needRelogin: isTokenExpired
        } as any;
      }
    } catch (error) {
      console.error('[AuthService] confirmEnterpriseSelection error:', error);
      return {
        success: false,
        message: '网络错误，请稍后重试',
      };
    }
  }

  /**
   * 手机号验证码登录
   */
  async smsLogin(phone: string, code: string): Promise<{ success: boolean; message: string; user?: any; token?: string }> {
    console.log('[AuthService] smsLogin called with phone:', phone, 'code:', code);
    try {
      const { getSmsLoginUrl } = await import('./endpoints');
      const url = getSmsLoginUrl();
      console.log('[AuthService] Request URL:', url);

      const response = await window.electron.api.fetch({
        url,
        method: 'POST',
        noAuth: true,
        // 同 smsLoginMultiEnterprise：单企业短信登录也必须限时。
        timeoutMs: 15_000,
        headers: {
          'Content-Type': 'application/json',
          'tenant-id': '1',
        },
        body: JSON.stringify({
          mobile: phone,
          code: code,
        }),
      });

    

      const data = response.data as { 
        code: number; 
        msg: string; 
        data: { 
          userId: number; 
          accessToken: string; 
          refreshToken: string; 
          expiresTime: string;
        } | null 
      };
    

      if (response.ok) {
        if (data.code === 0 && data.data) {
          console.log('[AuthService] Login success');
          
          const user: UserInfo = {
            id: String(data.data.userId),
            phone: phone,
            nickname: `用户${phone.slice(-4)}`,
            avatar: undefined,
            token: data.data.accessToken,
            refreshToken: data.data.refreshToken,
            expiresTime: data.data.expiresTime,
            // deptId 将从 getUserNewapiConfig 获取并设置
          };
          
          // 保存用户信息到本地配置
          this.saveUserToConfig(user);
          
          // 保存 token 到 sqliteStore，供主进程使用
          console.log('[AuthService] Saving auth tokens to sqliteStore...');
          await window.electron.store.set('auth_tokens', {
            accessToken: data.data.accessToken,
            refreshToken: data.data.refreshToken,
          });
          console.log('[AuthService] Auth tokens saved successfully');
          
          // 初始化 WebSocket 连接（登录成功后立即连接）
          console.log('[AuthService] Initializing WebSocket connection with new token...');
          // 先断开旧连接（如果存在）
          websocketService.disconnect();
          // 用新 token 连接
          websocketService.connect(data.data.accessToken);
          
          // 获取用户的 newapi 配置
          console.log('[AuthService] Fetching newapi config...');
          const newapiConfig = await this.getUserNewapiConfig(data.data.userId, data.data.accessToken);
          console.log('[AuthService] Newapi config result:', newapiConfig);
          
          // 保存 deptId 到用户信息
          if (newapiConfig.success && newapiConfig.deptId) {
            user.deptId = String(newapiConfig.deptId);
            if (newapiConfig.role) user.role = newapiConfig.role;
            if (newapiConfig.roleId != null) user.roleId = newapiConfig.roleId;
            console.log('[AuthService] Saved deptId to user:', user.deptId);
            // 重新保存用户信息到本地配置（包含 deptId）
            this.saveUserToConfig(user);
            console.log('[AuthService] User config updated with deptId');
          }
          
          if (newapiConfig.success) {
            // 只有当 apiKey 和 apiUrl 都有值时才保存配置
            if (newapiConfig.apiKey && newapiConfig.apiUrl) {
              console.log('[AuthService] Newapi config available, saving...');
              await this.saveNewapiConfig({
                apiKey: newapiConfig.apiKey,
                apiUrl: newapiConfig.apiUrl,
              });
            } else {
              console.log('[AuthService] Newapi config incomplete - apiKey:', !!newapiConfig.apiKey, 'apiUrl:', !!newapiConfig.apiUrl);
            }
          } else {
            console.log('[AuthService] Failed to get newapi config:', newapiConfig.message);
          }
          
          return {
            success: true,
            message: '登录成功',
            user: user,
            token: data.data.accessToken,
          };
        } else {
          console.log('[AuthService] Login failed:', data.msg);
          return {
            success: false,
            message: data.msg || '登录失败',
          };
        }
      } else {
        console.log('[AuthService] Response not ok, status:', response.status);
        return {
          success: false,
          message: describeFetchFailure(response),
        };
      }
    } catch (error) {
      console.error('[AuthService] smsLogin error:', error);
      return {
        success: false,
        message: '网络错误，请稍后重试',
      };
    }
  }

  /**
   * 获取企业余额
   * @param deptId 企业ID
   * @param token 访问令牌
   */
  async getEnterpriseBalance(deptId: number, token: string): Promise<{ success: boolean; balance?: number; message?: string }> {
    console.log('[AuthService] getEnterpriseBalance called with deptId:', deptId);
    try {
      const { getEnterpriseBalanceUrl } = await import('./endpoints');
      const url = `${getEnterpriseBalanceUrl()}?id=${deptId}`;
      console.log('[AuthService] Request URL:', url);

      const response = await window.electron.api.fetch({
        url,
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'tenant-id': '1',
          'Authorization': `Bearer ${token}`,
        },
      });

      console.log('[AuthService] getEnterpriseBalance response:', response);

      // 处理网络错误（data 为 null）
      if (!response.ok || !response.data) {
        console.log('[AuthService] Network error or empty response');
        return {
          success: false,
          message: '网络连接失败，请检查网络后重试',
        };
      }

      const data = response.data as EnterpriseBalanceResponse;
      console.log('[AuthService] Parsed data:', data);

      if (data.code === 0 && data.data) {
        console.log('[AuthService] Get balance success, balance:', data.data.balance);
        return {
          success: true,
          balance: data.data.balance,
        };
      } else {
        console.log('[AuthService] Get balance failed:', data.msg);
        return {
          success: false,
          message: data.msg || '获取余额失败',
        };
      }
    } catch (error) {
      console.error('[AuthService] getEnterpriseBalance error:', error);
      return {
        success: false,
        message: '网络错误，请稍后重试',
      };
    }
  }

  /**
   * 获取企业图标 URL（tenantId 从 token 解析，后端无记录时 data 为 null）
   * 后端双图字段：lightIconUrl（浅色）/ darkIconUrl（深色）；兼容旧字段 iconUrl（浅色）
   * @param token 访问令牌
   */
  async getEnterpriseLogo(token: string): Promise<{
    success: boolean;
    iconUrl?: string | null;
    systemName?: string | null;
  }> {
    console.log('[AuthService] getEnterpriseLogo called');
    try {
      const { getEnterpriseLogoUrl } = await import('./endpoints');
      const url = getEnterpriseLogoUrl();
      console.log('[AuthService] Request URL:', url);

      const response = await window.electron.api.fetch({
        url,
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
      });

      console.log('[AuthService] getEnterpriseLogo response:', response);

      if (!response.ok || !response.data) {
        console.log('[AuthService] getEnterpriseLogo network error or empty response');
        return { success: false };
      }

      const body = response.data as {
        code?: number;
        data?: { iconUrl?: string; systemName?: string } | null;
      };
      const iconUrl = body?.data?.iconUrl ?? null;
      const systemName = body?.data?.systemName;
      console.log('[AuthService] getEnterpriseLogo iconUrl:', iconUrl, 'systemName:', systemName);
      return { success: true, iconUrl, systemName };
    } catch (error) {
      console.error('[AuthService] getEnterpriseLogo error:', error);
      return { success: false };
    }
  }

  /**
   * 获取临时 Token（用于跨端跳转到 Web 充值页面）
   * @param scene 场景标识（如 "enterprise_recharge"）
   * @param token 访问令牌
   */
  async issueTempToken(scene: string, token: string): Promise<{ success: boolean; identityToken?: string; expiresInSeconds?: number; message?: string }> {
    console.log('[AuthService] issueTempToken called with scene:', scene);
    try {
      const { getIssueTempTokenUrl } = await import('./endpoints');
      const url = getIssueTempTokenUrl();
      console.log('[AuthService] Request URL:', url);

      const response = await window.electron.api.fetch({
        url,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'tenant-id': '1',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ scene }),
      });

      console.log('[AuthService] issueTempToken response:', response);

      // 处理网络错误（data 为 null）
      if (!response.ok || !response.data) {
        console.log('[AuthService] Network error or empty response');
        return {
          success: false,
          message: '网络连接失败，请检查网络后重试',
        };
      }

      const data = response.data as IssueTempTokenResponse;
      console.log('[AuthService] Parsed data:', data);

      if (data.code === 0 && data.data) {
        console.log('[AuthService] Issue temp token success, token:', data.data.identityToken);
        return {
          success: true,
          identityToken: data.data.identityToken,
          expiresInSeconds: data.data.expiresInSeconds,
        };
      } else {
        console.log('[AuthService] Issue temp token failed:', data.msg);
        return {
          success: false,
          message: data.msg || '获取临时 Token 失败',
        };
      }
    } catch (error) {
      console.error('[AuthService] issueTempToken error:', error);
      return {
        success: false,
        message: '网络错误，请稍后重试',
      };
    }
  }

  /**
   * 获取用户的 newapi 配置
   */
  async getUserNewapiConfig(userId: number, token: string): Promise<{ 
    success: boolean; 
    apiKey?: string; 
    apiUrl?: string; 
    deptId?: number; 
    nickname?: string;
    enterpriseName?: string;
    role?: string; // 展示给用户的角色名称
    roleId?: number; // 角色ID（用于权限判断）
    message?: string 
  }> {
    console.log('[AuthService] getUserNewapiConfig called with userId:', userId);
    try {
      const { getUserNewapiConfigUrl } = await import('./endpoints');
      const url = `${getUserNewapiConfigUrl()}?id=${userId}`;
      console.log('[AuthService] Request URL:', url);

      // 直接使用传入的 token，不使用 apiGet（因为此时 Redux Store 还没有更新）
      const response = await window.electron.api.fetch({
        url,
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'tenant-id': '1',
          'Authorization': `Bearer ${token}`,
        },
      });

      console.log('[AuthService] getUserNewapiConfig response:', response);
      console.log('[AuthService] Full response.data:', JSON.stringify(response.data, null, 2));

      // 处理网络错误（data 为 null 或 response 不成功）
      if (!response.ok || !response.data) {
        console.log('[AuthService] Network error or empty response');
        return {
          success: false,
          message: '网络连接失败，请检查网络后重试',
        };
      }

      const data = response.data as UserNewapiConfigResponse;
      console.log('[AuthService] Parsed data:', data);

      // 🔥 检查 401 错误（账号未登录）
      if (data.code === 401 || (data.msg && data.msg.includes('未登录'))) {
        console.log('[AuthService] Get newapi config failed: 账号未登录 (401)');
        return {
          success: false,
          message: '账号未登录',
        };
      }

      if (data.code === 0 && data.data) {
        console.log('[AuthService] Get newapi config success');
        console.log('[AuthService] apiKey:', data.data.apiKey);
        console.log('[AuthService] apiUrl:', data.data.apiUrl);
        console.log('[AuthService] deptId:', data.data.deptId);
        console.log('[AuthService] nickname:', data.data.nickname);
        console.log('[AuthService] deptName:', data.data.deptName);
        console.log('[AuthService] roles:', data.data.roles);
        
        const selectedRole = pickPrimaryEnterpriseRole(data.data.roles);
        const roleId = selectedRole?.id;
        const roleName = selectedRole
          ? getEnterpriseRoleDisplayLabel(roleId, selectedRole.name)
          : undefined;
        console.log('[AuthService] extracted role by id:', { roleId, roleName });
        
        return {
          success: true,
          apiKey: data.data.apiKey ?? undefined,
          apiUrl: data.data.apiUrl ?? undefined,
          deptId: data.data.deptId, // 返回部门ID
          nickname: data.data.nickname ?? undefined, // 返回昵称
          enterpriseName: data.data.deptName ?? undefined, // 返回企业名称
          role: roleName,
          roleId,
        };
      } else {
        console.log('[AuthService] Get newapi config failed:', data.msg);
        return {
          success: false,
          message: data.msg || '获取配置失败',
        };
      }
    } catch (error) {
      console.error('[AuthService] getUserNewapiConfig error:', error);
      // 如果是 401 错误，已经在 apiClient 中处理了
      return {
        success: false,
        message: '网络错误，请稍后重试',
      };
    }
  }

  /**
   * 验证手机号格式
   */
  isValidPhone(phone: string): boolean {
    const phoneRegex = /^1[3-9]\d{9}$/;
    return phoneRegex.test(phone);
  }

  /**
   * 启动倒计时
   */
  startCountdown(callback: (countdown: number) => void): void {
    if (this.countdownInterval) {
      clearInterval(this.countdownInterval);
    }

    let countdown = 60;
    callback(countdown);

    this.countdownInterval = window.setInterval(() => {
      countdown--;
      if (countdown <= 0) {
        if (this.countdownInterval) {
          clearInterval(this.countdownInterval);
          this.countdownInterval = null;
        }
        callback(0);
      } else {
        callback(countdown);
      }
    }, 1000);
  }

  /**
   * 清除倒计时
   */
  clearCountdown(): void {
    if (this.countdownInterval) {
      clearInterval(this.countdownInterval);
      this.countdownInterval = null;
    }
  }
}

export const authService = new AuthService();
