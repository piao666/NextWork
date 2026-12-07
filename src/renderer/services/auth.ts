import {
  type AuthLoginResult,
  type AuthSessionChangedEvent,
  AuthSessionStatus,
  AuthWebSocketEvent,
} from '@shared/auth/constants';
import {
  ENTERPRISE_AUTH_TIMEOUT_MS,
  EnterpriseAuthCode,
  EnterpriseAuthStorageKey,
  type EnterpriseLoginCredentials,
  EnterpriseLoginNextAction,
  type EnterpriseTokenExpiry,
  type UpdateOwnPasswordRequest,
  type UpdateOwnPasswordResult,
} from '@shared/auth/enterpriseAuth';
import { isSessionRejected, type SessionProbeResult, SessionProbeStatus } from '@shared/auth/sessionRecovery';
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
  updateQuota,
  type UserProfile,
  type UserQuota,
} from '../store/slices/authSlice';
import { clearCurrentSession, clearPendingPermissions, setSessions } from '../store/slices/coworkSlice';
import { logout as logoutAction, setLogoutNotice, type UserInfo } from '../store/slices/loginSlice';
import type { Model } from '../store/slices/modelSlice';
import {
  clearServerModels,
  setServerModels,
} from '../store/slices/modelSlice';
import { mergeManualOnlyModels } from '../components/modelSelectorModels';
import {
  getEnterpriseRoleDisplayLabel,
  pickPrimaryEnterpriseRole,
} from '../utils/enterpriseRole';
import {
  createEnterpriseAuthTrace,
  EnterpriseAuthOperation,
  EnterpriseAuthOutcome,
  EnterpriseAuthStage,
  type EnterpriseAuthTrace,
} from './enterpriseAuthDiagnostics';
import {
  completeEnterpriseLoginSession,
  type EnterpriseLoginProfile,
  EnterpriseLoginSessionError,
  type EnterpriseLoginSessionInput,
  EnterpriseLoginSessionIssue,
  getMissingEnterpriseUserFields,
} from './enterpriseLoginSession';
import { fetchEnterprisePaymentConfig } from './enterprisePayment';
import { i18nService } from './i18n';
import { getAuthResponseFailure, requestOwnPasswordUpdate, requestPasswordLogin } from './passwordAuth';
import { localStore } from './store';
import { websocketService } from './websocket';

export const AUTH_USER_STORE_KEY = 'auth_user';

const USER_CONFIG_KEY = EnterpriseAuthStorageKey.UserConfig;
const NEWAPI_CONFIG_KEY = EnterpriseAuthStorageKey.NewapiConfig;

/**
 * api:fetch 失败时的用户提示。超时（AbortSignal.timeout 触发，main 侧 statusText/error
 * 为 abort/timeout 文案）和「连不上」要分开讲：否则请求明明已经发出、只是没等到响应，
 * 用户看到「网络连接失败」会一直重试同一条挂住的路径。
 */
const describeFetchFailure = (response: { statusText?: string; error?: string }): string => {
  const detail = `${response.statusText || ''} ${response.error || ''}`;
  return /abort|timeout|timed out/i.test(detail)
    ? i18nService.t('enterpriseAuthLoginTimeout')
    : i18nService.t('enterpriseAuthNetworkError');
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
  cancelled?: boolean;
  needRelogin?: boolean;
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
  expiresTime: EnterpriseTokenExpiry;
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
  expiresTime: EnterpriseTokenExpiry | null;
  nextAction: EnterpriseLoginNextAction | null;
  deptId?: number;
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
  expiresTime: EnterpriseTokenExpiry;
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
  /** 模型评分（2026-11-09 后端新增，9 字段）：1 个综合分 + 8 个维度分。
   *  字段 → 维度的映射见 main 进程 intentModelRouting.ts 的
   *  SERVER_SCORE_DIMENSION_KEYS。null = 未评测（映射层已归一成 undefined），
   *  绝不当 0 分用。renderer 侧目前只透传，路由决策在主进程。 */
  score?: number;
  scoreAg?: number;
  scoreCo?: number;
  scoreRe?: number;
  scoreMm?: number;
  scoreKn?: number;
  scoreMl?: number;
  scoreIf?: number;
  scoreMa?: number;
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

export function mapPricingCatalogTextModelsToServerModels(
  textModels: PricingCatalogTextModel[],
): Model[] {
  return textModels.flatMap((model): Model[] => {
    const modelId = readString(model.modelId);
    if (!modelId) return [];

    const modelName = readString(model.modelName) || modelId;
    const provider = readString(model.providerLabel)
      || readString(model.provider)
      || 'KoniKoni';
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
      // 模型评分（2026-11-12 补）：与主进程 toServerModel 同款透传。路由决策在
      // 主进程（intentModelRouting / coworkAutoFailover 读 serverModelMetadataCache），
      // renderer 这份是同一批数据的镜像 —— 缺字段会让「按任务类别选模型」在
      // 展示侧与决策侧看到两套数据。
      score: model.score,
      scoreAg: model.scoreAg,
      scoreCo: model.scoreCo,
      scoreRe: model.scoreRe,
      scoreMm: model.scoreMm,
      scoreKn: model.scoreKn,
      scoreMl: model.scoreMl,
      scoreIf: model.scoreIf,
      scoreMa: model.scoreMa,
    };
  });
}

class AuthService {
  private enterpriseLoginSequence = 0;
  private enterpriseSessionTask: Promise<void> = Promise.resolve();
  private unsubCallback: (() => void) | null = null;
  private unsubQuotaChanged: (() => void) | null = null;
  private unsubSessionChanged: (() => void) | null = null;
  private unsubWindowState: (() => void) | null = null;
  private handleModelListUpdateBound: (() => void) | null = null;
  private lastRefreshTime = 0;
  /** ensureServerModelsLoaded 的在途任务，合并并发补火（见该方法注释）。 */
  private ensureServerModelsTask: Promise<boolean> | null = null;
  private loginAttemptSequence = 0;
  private forceLogoutTask: Promise<void> | null = null;
  private readonly handleAccountDisabled = () => {
    void this.forceLogout(i18nService.t('enterpriseAuthAccountDisabled'), { persistentNotice: true });
  };

  /**
   * Initialize: try to restore login state from persisted token.
   */
  async init() {
    // Clean up any existing listeners to prevent stacking on repeated init()
    this.destroy();
    websocketService.on(AuthWebSocketEvent.AccountDisabled, this.handleAccountDisabled);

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
    this.unsubQuotaChanged = window.electron.auth.onQuotaChanged(() => {
      this.refreshQuota();
      // 不 force：配额变化只说明「额度变了」，不是「模型列表变了」的信号。
      // 给它 force 会每次真打平台接口 + 可能触发一次引擎 reload，重载直接作废正在
      // 跑的定时任务（2026-09-28 踩过）。判据与代价见 refreshServerModels 的注释。
      this.loadServerModels();
    });
    this.unsubWindowState = window.electron.window.onStateChanged((state: any) => {
      const authState = store.getState();
      if (state.isFocused && (authState.auth.isLoggedIn || authState.login.isLoggedIn)) {
        const now = Date.now();
        if (now - this.lastRefreshTime > 30_000) {
          this.lastRefreshTime = now;
          this.refreshQuota();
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
        
        const restoreSequence = this.enterpriseLoginSequence;
        const [canContinueLogin, paymentConfig] = await Promise.all([
          this.loadServerModels(),
          fetchEnterprisePaymentConfig(
            Number(userConfig.userInfo.deptId),
            userConfig.userInfo.token!,
          ),
        ]);
        if (restoreSequence !== this.enterpriseLoginSequence) return;
        if (!canContinueLogin) {
          store.dispatch(setLoggedOut());
          store.dispatch(setAuthLoading(false));
          return;
        }
        if (paymentConfig) {
          userConfig.userInfo = { ...userConfig.userInfo, paymentConfig };
          await this.saveUserToConfig(userConfig.userInfo);
          if (restoreSequence !== this.enterpriseLoginSequence) return;
        }
        store.dispatch(loginSuccess(userConfig.userInfo));
        store.dispatch(setAuthLoading(false));
        this.refreshQuota();
        // 旧版企业账号登录只写 user_config，portal auth slice 从未初始化，
        // 导致文件云端/站点把这些已登录账号当未登录。这里预热一次 portal auth，
        // 把账号快照持久化到 auth_user 并填充 state.auth（不清理失败无副作用）。
        void this.refreshAuthState();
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
        });
      }
    } catch (error) {
      console.error('[AuthService] Failed to restore login state:', error);
      store.dispatch(setAuthTemporarilyUnavailable({
        hasCredentials: store.getState().auth.isLoggedIn,
      }));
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
   * Fetch login URL from overmind.
   *
   * 2026-10-26：这里原本在接口失败时回落到网易门户登录页（`getPortalLoginUrl()` →
   * c.youdao.com 的 lobsterai 站点）。用户拍板「凡是网易相关的都删了，不要出现网易链接」，
   * 所以宁可明确失败让用户重试，也不把用户送去网易域名。取不到地址时抛错，
   * 并派发 toast —— 调用方有 `void authService.login()` 这种不接异常的写法，没 toast 就静默了。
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
    writeAuthRendererLog('warn', 'login URL unavailable; aborting login (no NetEase fallback)');
    const message = i18nService.t('welcomeLoginFailed');
    window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
    throw new Error(message);
  }

  /**
   * Handle OAuth callback with auth code.
   */
  async handleCallback(code: string): Promise<boolean> {
    const sequence = this.enterpriseLoginSequence;
    writeAuthRendererLog('info', 'received login callback; starting token exchange');
    try {
      const result = await window.electron.auth.exchange(code);
      if (sequence !== this.enterpriseLoginSequence) return false;
      if (result.success) {
        writeAuthRendererLog('info', 'login callback exchange succeeded');
        const canContinueLogin = await this.loadServerModels();
        if (sequence !== this.enterpriseLoginSequence) return false;
        if (!canContinueLogin) {
          return false;
        }
        store.dispatch(setLoggedIn({ user: result.user, quota: result.quota }));
        store.dispatch(setLogoutNotice(null));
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
    } = {},
  ): Promise<AuthStateRefreshResult> {
    const sequence = this.enterpriseLoginSequence;
    try {
      const result = await window.electron.auth.getUser();
      if (sequence !== this.enterpriseLoginSequence) {
        const current = store.getState().auth;
        return { isLoggedIn: current.isLoggedIn, user: current.user, quota: current.quota };
      }
      if (result.success && result.user) {
        store.dispatch(setLoggedIn({ user: result.user, quota: result.quota }));
        await this.loadServerModels();
        return { isLoggedIn: true, user: result.user, quota: result.quota ?? null };
      }

      const status = result.status ?? (
        result.hasCredentials
          ? AuthSessionStatus.TemporarilyUnavailable
          : AuthSessionStatus.Unauthenticated
      );

      if (status === AuthSessionStatus.TemporarilyUnavailable) {
        store.dispatch(setAuthTemporarilyUnavailable({
          hasCredentials: result.hasCredentials === true,
          cachedUser: result.cachedUser ?? null,
        }));
      } else if (status === AuthSessionStatus.Expired) {
        await this.forceLogout(i18nService.t('enterpriseAuthLoginExpired'), { expired: true });
      } else if (options.clearOnFailure) {
        await this.applyLoggedOutState(false);
      }
    } catch {
      store.dispatch(setAuthTemporarilyUnavailable({
        hasCredentials: store.getState().auth.isLoggedIn,
      }));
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
    this.cancelEnterpriseLogin();
    await this.enterpriseSessionTask;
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
    return getMissingEnterpriseUserFields(userInfo).length === 0;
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
    return getMissingEnterpriseUserFields(userInfo);
  }

  /**
   * 强制登出并清理所有状态（用于参数校验失败或 401 错误）
   */
  forceLogout(reason: string = i18nService.t('coworkErrorNextWorkLoginExpired'), options: { persistentNotice?: boolean; expired?: boolean } = {}): Promise<void> {
    if (options.persistentNotice) store.dispatch(setLogoutNotice(reason));
    if (this.forceLogoutTask) return this.forceLogoutTask;
    this.cancelEnterpriseLogin();
    this.loginAttemptSequence += 1;
    console.log('[AuthService] Force logout:', reason);
    writeAuthRendererLog('info', `Forced logout started; persistentNotice=${!!options.persistentNotice}; wsConnected=${websocketService.isConnected()}`);
    websocketService.disconnect();
    this.clearCountdown();
    store.dispatch(logoutAction());
    store.dispatch(options.expired ? setAuthExpired() : setLoggedOut());
    store.dispatch(clearServerModels());
    store.dispatch(setSessions([]));
    store.dispatch(clearCurrentSession());
    store.dispatch(clearPendingPermissions());
    if (!store.getState().login.logoutNotice) {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: reason }));
    }
    const cleanup = async () => {
      const results = await Promise.allSettled([
        Promise.resolve().then(() => window.electron.auth.logout({ localOnly: true })),
        localStore.setItem(USER_CONFIG_KEY, { isLoggedIn: false, userInfo: null }),
        localStore.setItem(EnterpriseAuthStorageKey.Tokens, null),
        this.clearNewapiConfig(),
      ]);
      for (const result of results) {
        if (result.status === 'rejected') console.error('[AuthService] Forced logout cleanup failed:', result.reason);
      }
      await this.resetCoworkViewForAccountChange();
      writeAuthRendererLog('info', 'Forced logout finished');
    };
    this.forceLogoutTask = cleanup().finally(() => { this.forceLogoutTask = null; });
    return this.forceLogoutTask;
  }

  async checkWebSocketSession(): Promise<SessionProbeResult> {
    const attempt = this.enterpriseLoginSequence;
    const user = this.getUserInfo();
    if (!user || this.forceLogoutTask) return { status: SessionProbeStatus.Superseded };
    const current = () => attempt === this.enterpriseLoginSequence;
    try {
      const token = await window.electron.auth.getAccessToken();
      if (!current()) return { status: SessionProbeStatus.Superseded };
      if (!token) {
        await this.forceLogout(i18nService.t('enterpriseAuthLoginExpired'));
        return { status: SessionProbeStatus.Expired };
      }
      if (!user.deptId) return { status: SessionProbeStatus.Unavailable };
      const { getEnterpriseBalanceUrl } = await import('./endpoints');
      const response = await window.electron.api.fetch({
        url: `${getEnterpriseBalanceUrl()}?id=${encodeURIComponent(user.deptId)}`,
        method: 'GET', timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS,
        headers: { Authorization: `Bearer ${token}`, 'tenant-id': '1' },
      });
      if (!current()) return { status: SessionProbeStatus.Superseded };
      if (isSessionRejected(response)) {
        await this.forceLogout(i18nService.t('enterpriseAuthLoginExpired'));
        return { status: SessionProbeStatus.Expired };
      }
      if (!response.ok || response.data?.code !== EnterpriseAuthCode.Success) return { status: SessionProbeStatus.Unavailable };
      const accessToken = await window.electron.auth.getAccessToken();
      return current() ? { status: SessionProbeStatus.Valid, accessToken: accessToken || token } : { status: SessionProbeStatus.Superseded };
    } catch {
      return { status: current() ? SessionProbeStatus.Unavailable : SessionProbeStatus.Superseded };
    }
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
      // Routine profile/balance updates must preserve the authoritative auth_user
      // profile (including yid/userId). Only login transitions replace that identity.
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
      console.debug('[AuthService] Saving model access configuration');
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
    const sequence = this.enterpriseLoginSequence;
    try {
      const result = await window.electron.auth.getQuota();
      if (sequence !== this.enterpriseLoginSequence) return;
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

  // fetchProfileSummary 已于 2026-11-04 删除：GetProfileSummary 后端不存在（我们没这
  // 功能，无积分明细数据源），authSlice.profileSummary / setProfileSummary 一并摘除。

  // claimCreditsFinalReward 已于 2026-11-04 删除：后端无 credits-reset-campaign
  // 路由（见 main.ts AuthIpcChannel.ClaimCreditsFinalReward 删除注释）。

  /**
   * Get current access token (for proxy API calls).
   */
  getAccessToken(): string | null {
    try {
      const state = store.getState();
      // 从 Redux store 获取（SMS 登录的 token）
      const loginState = state.login;
      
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
    this.cancelEnterpriseLogin();
    websocketService.off(AuthWebSocketEvent.AccountDisabled, this.handleAccountDisabled);
    this.unsubCallback?.();
    this.unsubCallback = null;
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
    if (this.forceLogoutTask || store.getState().login.logoutNotice) return;
    writeAuthRendererLog('warn', `login session expired (${event.reason})`);
    await this.forceLogout(i18nService.t('coworkErrorNextWorkLoginExpired'), { expired: true });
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
      await window.electron.store.set(AUTH_USER_STORE_KEY, user);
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
    const sequence = this.enterpriseLoginSequence;
    try {
      const modelsResult = await window.electron.auth.getModels({ force: options.force === true });
      if (sequence !== this.enterpriseLoginSequence) {
        // 这里是真的丢数据：主进程那份 getModels 已经 200 返回了非空清单，只因为
        // await 期间有人 bump 了登录序号（并发登录/登出/refreshAuthState），结果被
        // 静默丢弃 → store 里模型列表永久为空 → 选择器停在「请先在设置中配置模型」。
        // 2026-11-02 用户报障就是这个：主进程日志七次 200、零失败，界面上却空着。
        // 原来这里直接 return false，一个字都不留，现场完全没法归因。
        writeAuthRendererLog(
          'warn',
          `discarding model list response: login sequence changed ${sequence} → ${this.enterpriseLoginSequence}`
          + ` (success=${modelsResult.success}, models=${Array.isArray(modelsResult.models) ? modelsResult.models.length : 'n/a'})`,
        );
        return false;
      }
      if (!modelsResult.success) {
        if (modelsResult.error === 'MISSING_DEPT_ID') {
          await this.forceLogout('登录信息不完整，请重新登录');
          return false;
        } else if (modelsResult.error === 'OPENCLAW_CONFIG_SYNC_FAILED') {
          writeAuthRendererLog('warn', 'KoniKoni 模型配置同步失败，暂不进入主界面');
          return false;
        }
        // 服务端模型列表接口偶发超时/失败（如 test 环境 modellist 15s 无响应）。
        // 会话本身已通过 WebSocket/登录态校验，模型列表属于非关键元数据，失败时
        // 不应把已恢复的登录态打回登录页：降级保留本地已有模型继续登录。
        writeAuthRendererLog(
          'warn',
          `服务端模型列表加载失败，降级使用已有模型继续登录 (reason=${modelsResult.error ?? 'unknown'})`,
        );
        void this.loadPublicPricingCatalogModels();
        return true;
      }

      const models = mapAvailableServerModelsToModels(modelsResult.models ?? []);

      if (canEnterAppAfterModelSync(modelsResult)) {
        // 手选专用（自部署）模型并进 redux 清单（2026-11-16）：服务端目录不下发它们，
        // 但「手选列表可见 + 选中后 ref 能解析」都依赖 availableModels 里有这一条 ——
        // 缺了它，resolveOpenClawModelRef 解析不出 xjyh-ds-flash，胶囊回落 agent
        // 默认（deepseek），显示与提交两层同时错位。列表渲染的可见性控制在
        // ModelSelector（仅非 auto 显示），这里只保证数据在场。服务端已下发同 id 的
        // 不再重复追加（mergeManualOnlyModels，2026-12-02）。
        const mergedModels = mergeManualOnlyModels(models);
        store.dispatch(setServerModels(mergedModels));
        writeAuthRendererLog('info', `Loaded ${models.length} models from auth:getModels (+${mergedModels.length - models.length} manual-only)`);
      } else {
        writeAuthRendererLog('warn', 'Model loading returned no usable models; login cannot continue');
        return false;
      }
      return true;
    } catch (error) {
      writeAuthRendererLog(
        'warn',
        `Failed to load server models: ${error instanceof Error ? error.message : String(error)}`,
      );
      // 如果是 UNAUTHORIZED 错误，说明已经触发了强制登出，不需要额外处理
      if (error instanceof Error && error.message === 'UNAUTHORIZED') {
        writeAuthRendererLog('info', '401 错误已由 apiClient 处理，用户将被重定向到登录页');
        return false;
      }
      return false;
    }
  }

  /**
   * 服务端模型清单自愈：已登录、但 store 里一个服务端模型都没有时补一次加载。
   *
   * 背景（2026-11-02 用户报障）：模型选择器停在「请先在设置中配置模型」，**退出
   * 重开就好**，点窗口聚焦、进设置页都不管用。根因是 loadServerModels 只在登录/
   * 恢复那一趟跑一次，失败、或成功但被登录序号竞态丢弃之后，再没有任何人回头
   * 重试 —— 列表就永久停在空，直到下一次冷启动重新走一遍。
   *
   * 判据只看 store，不看调用方意图：该不该加载由「现在有没有服务端模型」决定，
   * 而不是由「谁在什么时候发起的」决定。
   *
   * 返回值同样是 store 判据（现在有没有服务端模型），**不是** loadServerModels 的
   * 返回值：那条路在普通失败时会「降级成功」（返回 true 但列表仍可能为空），拿去
   * 判断要不要继续重试会直接哑火。
   *
   * 不带 force：这不是「模型变了」的信号，吃主进程那份 60s TTL 缓存即可。force
   * 的代价是可能触发配置同步与引擎 reload、打断正在跑的那一轮，见 refreshServerModels。
   *
   * 调用方可能不止一个（界面上同时挂多个 ModelSelector）：并发合并成一个任务，
   * 免得几处同时补火。
   */
  async ensureServerModelsLoaded(): Promise<boolean> {
    const state = store.getState();
    // 2026-11-04：这里必须和 ModelSelector / App 的登录判据一致（state.auth ||
    // state.login）。免登录恢复路径 loginSuccess 只写 state.login，state.auth 要等
    // refreshAuthState() 预热才亮 —— 只看 state.auth 会让自动重试在这段窗口里
    // 「已登录但不敢确认」，直接 return false 不补火。
    if (!state.auth.isLoggedIn && !state.login.isLoggedIn) return false;
    if (state.model.availableModels.some(model => model.isServerModel)) return true;
    writeAuthRendererLog('info', 'server model list is empty while logged in; retrying load');
    if (!this.ensureServerModelsTask) {
      this.ensureServerModelsTask = this.loadServerModels()
        .catch(() => false)
        .finally(() => {
          this.ensureServerModelsTask = null;
        });
    }
    await this.ensureServerModelsTask;
    return store.getState().model.availableModels.some(model => model.isServerModel);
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
   * 「刚更新了配置或插件，或系统刚从睡眠唤醒，AI 引擎重启了一下，这一轮被中断。
   * 稍后会自动重试，无需操作。」（2026-11-11 又并列补了「系统从睡眠唤醒」成因，
   * host-thaw 渠道重启也走这个出口——见 i18n.ts），上面引的是当时的原文，
   * 段落说明见 i18n.ts）。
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

  cancelEnterpriseLogin(): void {
    this.enterpriseLoginSequence += 1;
  }

  private async completeEnterpriseLogin(input: EnterpriseLoginSessionInput, attempt: number, trace: EnterpriseAuthTrace): Promise<LoginResponse> {
    trace.protect(input.credentials.accessToken, input.credentials.refreshToken);
    trace.log(EnterpriseAuthStage.Session, EnterpriseAuthOutcome.Started);
    let stage: EnterpriseAuthStage = EnterpriseAuthStage.Response;
    let profileFailure: EnterpriseLoginProfile | undefined;
    const enterStage = (nextStage: EnterpriseAuthStage) => {
      if (stage === nextStage) return;
      stage = nextStage;
      trace.log(stage, EnterpriseAuthOutcome.Started);
    };
    const task = Promise.all([this.enterpriseSessionTask, this.forceLogoutTask]).then(() => completeEnterpriseLoginSession(input, {
      isCurrent: () => attempt === this.enterpriseLoginSequence,
      getProfile: async (userId, token) => {
        enterStage(EnterpriseAuthStage.Profile);
        const profile = await this.getUserNewapiConfig(userId, token);
        trace.protect(profile.apiKey);
        if (!profile.success) profileFailure = profile;
        return profile;
      },
      getBalance: (deptId, token) => {
        enterStage(EnterpriseAuthStage.Balance);
        return this.getEnterpriseBalance(deptId, token);
      },
      getPaymentConfig: fetchEnterprisePaymentConfig,
      getTokens: () => window.electron.store.get(EnterpriseAuthStorageKey.Tokens),
      set: async (key, value) => {
        if (stage === EnterpriseAuthStage.Balance) enterStage(EnterpriseAuthStage.Persistence);
        await window.electron.store.set(key, value);
        if (key === EnterpriseAuthStorageKey.UserConfig) {
          // This callback is login-only (including rollback), unlike saveUserToConfig.
          // Replace rather than merge so the previous account's profile cannot survive.
          const config = value as { isLoggedIn: boolean; userInfo: UserInfo | null };
          await window.electron.store.set(AUTH_USER_STORE_KEY, config.isLoggedIn ? config.userInfo : null);
        }
      },
      loadModels: () => {
        enterStage(EnterpriseAuthStage.Models);
        return this.loadServerModels();
      },
      connect: token => {
        enterStage(EnterpriseAuthStage.WebSocket);
        websocketService.disconnect();
        websocketService.connect(token);
      },
    }));
    this.enterpriseSessionTask = task.then(() => undefined, () => undefined);
    try {
      const user = await task;
      trace.log(EnterpriseAuthStage.Session, EnterpriseAuthOutcome.Succeeded, { userId: user.id, deptId: user.deptId });
      if (import.meta.env.DEV) {
        console.log('[EnterpriseAuthDebug] Login succeeded; deptId:', user.deptId);
        console.log('[EnterpriseAuthDebug] accessToken:', user.token);
      }
      return { success: true, message: i18nService.t('enterpriseAuthLoginSuccess'), user, token: user.token };
    } catch (error) {
      const issue = error instanceof EnterpriseLoginSessionError ? error.issue : EnterpriseLoginSessionIssue.Profile;
      trace.log(stage, issue === EnterpriseLoginSessionIssue.Cancelled ? EnterpriseAuthOutcome.Cancelled : EnterpriseAuthOutcome.Failed, {
        code: profileFailure?.code,
        httpStatus: profileFailure?.httpStatus,
        message: profileFailure?.message || i18nService.t(issue),
        error: error instanceof EnterpriseLoginSessionError ? error.originalError : error,
      });
      return { success: false, message: i18nService.t(issue), cancelled: issue === EnterpriseLoginSessionIssue.Cancelled };
    }
  }

  async passwordLogin(username: string, password: string): Promise<LoginResponse> {
    const attempt = ++this.enterpriseLoginSequence;
    const trace = createEnterpriseAuthTrace(EnterpriseAuthOperation.PasswordLogin, [username.trim(), password]);
    const result = await requestPasswordLogin({ username, password }, trace);
    if (attempt !== this.enterpriseLoginSequence) {
      trace.log(EnterpriseAuthStage.Session, EnterpriseAuthOutcome.Cancelled);
      return { success: false, message: '', cancelled: true };
    }
    if (!result.success) return result;
    return this.completeEnterpriseLogin({ credentials: result.data, username: username.trim() }, attempt, trace);
  }

  async updateOwnPassword(request: UpdateOwnPasswordRequest): Promise<UpdateOwnPasswordResult> {
    const trace = createEnterpriseAuthTrace(EnterpriseAuthOperation.UpdatePassword);
    const user = this.getUserInfo();
    const accessToken = user?.token;
    trace.protect(request.oldPassword, request.newPassword, user?.username, accessToken);
    if (!accessToken) {
      const failure = { success: false as const, code: EnterpriseAuthCode.Unauthorized, message: i18nService.t('enterpriseAuthLoginExpired') };
      trace.log(EnterpriseAuthStage.Input, EnterpriseAuthOutcome.Failed, failure);
      return failure;
    }
    const attempt = this.enterpriseLoginSequence;
    trace.log(EnterpriseAuthStage.PasswordUpdate, EnterpriseAuthOutcome.Started, { userId: user.id, deptId: user.deptId });
    const result = await requestOwnPasswordUpdate(request, accessToken, trace);
    const currentUser = this.getUserInfo();
    if (attempt !== this.enterpriseLoginSequence || currentUser?.token !== accessToken || currentUser.id !== user.id || currentUser.deptId !== user.deptId) {
      trace.log(EnterpriseAuthStage.PasswordUpdate, EnterpriseAuthOutcome.Cancelled, { userId: user.id, deptId: user.deptId });
      return { success: false, message: '', cancelled: true };
    }
    if (result.success) {
      trace.log(EnterpriseAuthStage.PasswordUpdate, EnterpriseAuthOutcome.Succeeded, { userId: user.id, deptId: user.deptId });
    } else if (result.code === EnterpriseAuthCode.Unauthorized) {
      await this.forceLogout(i18nService.t('enterpriseAuthLoginExpired'));
    }
    return result;
  }

  async sendCode(phone: string, captchaVerification = ''): Promise<SendCodeResponse> {
    try {
      const { getSendSmsCodeUrl } = await import('./endpoints');
      const response = await window.electron.api.fetch({
        url: getSendSmsCodeUrl(),
        method: 'POST',
        noAuth: true,
        timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS,
        headers: { 'Content-Type': 'application/json', 'tenant-id': '1' },
        body: JSON.stringify({ captchaVerification, mobile: phone, scene: 21 }),
      });
      const failure = getAuthResponseFailure(response, 'enterpriseAuthSendCodeFailed');
      if (failure) return failure;
      const body = response.data as SendSmsCodeResponse;
      if (body.data !== true) return { success: false, message: i18nService.t('enterpriseAuthSendCodeFailed') };
      return { success: true, message: i18nService.t('enterpriseAuthCodeSent'), expireSeconds: 60 };
    } catch {
      return { success: false, message: i18nService.t('enterpriseAuthNetworkError') };
    }
  }

  async smsLoginMultiEnterprise(phone: string, code: string): Promise<LoginResponse & {
    nextAction?: EnterpriseLoginNextAction;
    preLoginToken?: string;
    enterprises?: EnterpriseIdentity[];
  }> {
    const attempt = ++this.enterpriseLoginSequence;
    const trace = createEnterpriseAuthTrace(EnterpriseAuthOperation.SmsLogin, [phone, code]);
    try {
      const { getSmsLoginUrl } = await import('./endpoints');
      const url = getSmsLoginUrl();
      trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Started, { endpoint: url });
      const response = await window.electron.api.fetch({
        url,
        method: 'POST',
        noAuth: true,
        timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS,
        headers: { 'Content-Type': 'application/json', 'tenant-id': '1' },
        body: JSON.stringify({ mobile: phone, code, loginChannel: '3' }),
      });
      if (attempt !== this.enterpriseLoginSequence) {
        trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Cancelled);
        return { success: false, message: '', cancelled: true };
      }
      const responseCode = (response.data as { code?: unknown } | null)?.code;
      const diagnostics = { httpStatus: response.status, code: typeof responseCode === 'number' ? responseCode : undefined, response: response.data };
      if (response.status === 0) {
        const message = describeFetchFailure(response);
        trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { ...diagnostics, message });
        return { success: false, message };
      }
      const failure = getAuthResponseFailure(response, 'enterpriseAuthLoginFailed');
      if (failure) {
        trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { ...diagnostics, message: failure.message });
        return failure;
      }
      const loginData = (response.data as { data: MultiEnterpriseSmsLoginData | null }).data;
      if (!loginData) {
        trace.log(EnterpriseAuthStage.Response, EnterpriseAuthOutcome.Failed, { ...diagnostics, invalidFields: ['data'] });
        return { success: false, message: i18nService.t('enterpriseAuthInvalidResponse') };
      }
      if (loginData.nextAction === EnterpriseLoginNextAction.SelectEnterprise) {
        if (!loginData.preLoginToken || !Array.isArray(loginData.enterprises) || loginData.enterprises.length === 0) {
          trace.log(EnterpriseAuthStage.Response, EnterpriseAuthOutcome.Failed, diagnostics);
          return { success: false, message: i18nService.t('enterpriseAuthInvalidResponse') };
        }
        trace.log(EnterpriseAuthStage.EnterpriseSelection, EnterpriseAuthOutcome.Required, diagnostics);
        return {
          success: true,
          message: i18nService.t('enterpriseAuthSelectEnterprise'),
          nextAction: EnterpriseLoginNextAction.SelectEnterprise,
          preLoginToken: loginData.preLoginToken,
          enterprises: loginData.enterprises,
        };
      }
      if (loginData.nextAction != null && loginData.nextAction !== EnterpriseLoginNextAction.DirectLogin) {
        trace.log(EnterpriseAuthStage.Response, EnterpriseAuthOutcome.Failed, { ...diagnostics, invalidFields: ['nextAction'] });
        return { success: false, message: i18nService.t('enterpriseAuthInvalidResponse') };
      }
      trace.log(EnterpriseAuthStage.Response, EnterpriseAuthOutcome.Succeeded, diagnostics);
      const result = await this.completeEnterpriseLogin({
        credentials: loginData as EnterpriseLoginCredentials,
        phone,
      }, attempt, trace);
      return { ...result, nextAction: EnterpriseLoginNextAction.DirectLogin };
    } catch (error) {
      const message = i18nService.t('enterpriseAuthNetworkError');
      trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { message, error });
      return { success: false, message };
    }
  }

  async confirmEnterpriseSelection(
    preLoginToken: string,
    deptId: number,
    identity?: { phone: string; enterprise: EnterpriseIdentity },
  ): Promise<LoginResponse> {
    const attempt = ++this.enterpriseLoginSequence;
    const trace = createEnterpriseAuthTrace(EnterpriseAuthOperation.ConfirmEnterprise, [preLoginToken, identity?.phone ?? '']);
    try {
      const { getSmsLoginConfirmUrl } = await import('./endpoints');
      const url = getSmsLoginConfirmUrl();
      trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Started, { endpoint: url, deptId });
      const response = await window.electron.api.fetch({
        url,
        method: 'POST',
        noAuth: true,
        timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS,
        headers: { 'Content-Type': 'application/json', 'tenant-id': '1' },
        body: JSON.stringify({ preLoginToken, deptId }),
      });
      if (attempt !== this.enterpriseLoginSequence) {
        trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Cancelled);
        return { success: false, message: '', cancelled: true };
      }
      const responseCode = (response.data as { code?: unknown } | null)?.code;
      const diagnostics = { httpStatus: response.status, code: typeof responseCode === 'number' ? responseCode : undefined, response: response.data };
      if (response.status === 0) {
        const message = describeFetchFailure(response);
        trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { ...diagnostics, message });
        return { success: false, message };
      }
      const failure = getAuthResponseFailure(response, 'enterpriseAuthLoginFailed');
      if (failure) {
        trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { ...diagnostics, message: failure.message });
        return {
          ...failure,
          needRelogin: failure.code === EnterpriseAuthCode.PreLoginExpired || failure.code === EnterpriseAuthCode.Unauthorized,
        };
      }
      const loginData = (response.data as { data: LoginConfirmData | null }).data;
      if (!loginData) {
        trace.log(EnterpriseAuthStage.Response, EnterpriseAuthOutcome.Failed, { ...diagnostics, invalidFields: ['data'] });
        return { success: false, message: i18nService.t('enterpriseAuthInvalidResponse') };
      }
      trace.log(EnterpriseAuthStage.Response, EnterpriseAuthOutcome.Succeeded, diagnostics);
      return this.completeEnterpriseLogin({
        credentials: { ...loginData, deptId },
        phone: identity?.phone,
        enterprise: identity?.enterprise,
        waitForModels: false,
      }, attempt, trace);
    } catch (error) {
      const message = i18nService.t('enterpriseAuthNetworkError');
      trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { message, error });
      return { success: false, message };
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
          expiresTime: EnterpriseTokenExpiry;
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
          
          // 保存用户信息到本地配置，并在真正登录时替换主进程账号身份。
          await this.saveUserToConfig(user);
          await window.electron.store.set(AUTH_USER_STORE_KEY, user);
          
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
    const attempt = this.enterpriseLoginSequence;
    console.log('[AuthService] getEnterpriseBalance called with deptId:', deptId);
    try {
      const { getEnterpriseBalanceUrl } = await import('./endpoints');
      const url = `${getEnterpriseBalanceUrl()}?id=${deptId}`;
      console.log('[AuthService] Request URL:', url);

      const response = await window.electron.api.fetch({
        url,
        method: 'GET',
        timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS,
        headers: {
          'Content-Type': 'application/json',
          'tenant-id': '1',
          'Authorization': `Bearer ${token}`,
        },
      });

      if (attempt !== this.enterpriseLoginSequence) return { success: false };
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
        // zs-admin 把「未登录」包在 HTTP 200 里：`{"code":401,"msg":"账号未登录"}`。
        // 这条链路直连 window.electron.api.fetch，**不走** apiClient.apiRequest 那道
        // `response.status === 401 → forceLogout` 的闸门，所以过去 token 过期时界面
        // 既不登出也不提示，只表现为余额一直取不到 —— 用户看到的就是「金额对不上」。
        // 2026-10-26 客户现场：balance 每秒轮询 1~2 次、次次 code 401，连刷几小时
        // 没有一次提示，用户完全无从判断该重新登录。
        if (data.code === 401 || data.code === 40100 || data.code === 40101) {
          writeAuthRendererLog('warn', `Balance API rejected authentication; code=${data.code}; wsConnected=${websocketService.isConnected()}`);
          await this.forceLogout('登录已过期，请重新登录');
          return { success: false, message: '登录已过期，请重新登录' };
        }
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
  async getUserNewapiConfig(userId: number, token: string): Promise<EnterpriseLoginProfile> {
    try {
      const { getUserNewapiConfigUrl } = await import('./endpoints');
      const response = await window.electron.api.fetch({
        url: getUserNewapiConfigUrl() + '?id=' + userId,
        method: 'GET',
        timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS,
        headers: {
          'Content-Type': 'application/json',
          'tenant-id': '1',
          Authorization: 'Bearer ' + token,
        },
      });
      const failure = getAuthResponseFailure(response, 'enterpriseAuthProfileFailed');
      if (failure) return { ...failure, httpStatus: response.status };
      const body = response.data as UserNewapiConfigResponse;
      if (!body.data || typeof body.data !== 'object') {
        return { success: false, code: body.code, httpStatus: response.status, message: i18nService.t('enterpriseAuthProfileFailed') };
      }
      const profile = body.data;
      const selectedRole = pickPrimaryEnterpriseRole(profile.roles);
      return {
        success: true,
        apiKey: typeof profile.apiKey === 'string' ? profile.apiKey : undefined,
        apiUrl: typeof profile.apiUrl === 'string' ? profile.apiUrl : undefined,
        deptId: profile.deptId,
        username: typeof profile.username === 'string' ? profile.username : undefined,
        phone: typeof profile.mobile === 'string' ? profile.mobile : typeof profile.phone === 'string' ? profile.phone : undefined,
        nickname: typeof profile.nickname === 'string' ? profile.nickname : undefined,
        enterpriseName: typeof profile.deptName === 'string' ? profile.deptName : undefined,
        role: selectedRole ? getEnterpriseRoleDisplayLabel(selectedRole.id, selectedRole.name) : undefined,
        roleId: selectedRole?.id,
      };
    } catch {
      return { success: false, message: i18nService.t('enterpriseAuthNetworkError') };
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
