import type { NextworkAppProfile } from '../../../shared/runtimeEnvironment';
import {
  TIANWEN_DEFAULT_BASE_URL,
  TIANWEN_DEV_BASE_URL,
  type TianwenConfig,
} from '../../../shared/tianwen/constants';
import { LOCAL_ACCOUNT_OWNER_KEY } from '../../accountOwner';
import { APP_PROFILE } from '../../appConstants';
import type { SqliteStore } from '../../sqliteStore';
import { OpenClawConfigImpact } from '../openclawConfigImpact';
import { tianwenNextWorkConnect } from './tianwenAuthClient';
import { ensureNextWorkKb } from './tianwenClient';
import { getTianwenConfig, setTianwenConfig } from './tianwenConfigStore';

const TIANWEN_BASE_URL_ENV = 'NEXTWORK_TIANWEN_BASE_URL';
const LOGIN_STATE_SETTLE_DELAY_MS = 250;
const AUTO_CONNECT_RETRY_DELAYS_MS = [2_000, 10_000] as const;
const AUTH_USER_STORE_KEY = 'auth_user';

function hasCurrentAccountIdentity(store: SqliteStore): boolean {
  const authUser = store.get<Record<string, unknown>>(AUTH_USER_STORE_KEY);
  if (authUser && Object.keys(authUser).length > 0) return true;
  const userConfig = store.get<{ userInfo?: Record<string, unknown> }>('user_config');
  return Boolean(userConfig?.userInfo && Object.keys(userConfig.userInfo).length > 0);
}

export interface TianwenAutoConnectResult {
  config: TianwenConfig;
  createdUser: boolean;
  createdTenant: boolean;
}

interface TianwenAccountConnection {
  userId: string;
  tenantId: string;
  tenantName: string;
  apiKey: string;
  createdUser: boolean;
  createdTenant: boolean;
}

export interface TianwenAutoConnectorDeps {
  getStore: () => SqliteStore;
  getAccountOwnerKey: () => string;
  syncOpenClawConfig: (options: {
    reason: string;
    restartGatewayIfRunning?: boolean;
    expectedImpact?: OpenClawConfigImpact;
  }) => Promise<{ success: boolean; changed: boolean }>;
  connectAccount?: (accessToken: string, baseUrl?: string) => Promise<TianwenAccountConnection>;
  ensureKnowledgeBase?: (config: TianwenConfig) => Promise<string>;
  getEnvironment?: () => NodeJS.ProcessEnv;
  getAppProfile?: () => NextworkAppProfile;
  now?: () => Date;
}

export interface TianwenAutoConnector {
  connectCurrentUser: (baseUrl?: string) => Promise<TianwenAutoConnectResult>;
  schedule: (reason: string) => void;
}

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function resolveProfileBaseUrl(
  environment: NodeJS.ProcessEnv,
  appProfile: NextworkAppProfile,
): string {
  if (
    environment.NEXTWORK_API_ENV === 'test'
    || appProfile === 'dev'
    || appProfile === 'test'
  ) {
    return TIANWEN_DEV_BASE_URL;
  }
  return TIANWEN_DEFAULT_BASE_URL;
}

/**
 * Creates the single login-bound connection coordinator for the knowledge-base service.
 * Upload and search paths intentionally do not call this coordinator: login is the only
 * place that provisions the remote account, API key, and managed knowledge base.
 */
export function createTianwenAutoConnector(
  deps: TianwenAutoConnectorDeps,
): TianwenAutoConnector {
  const connectAccount = deps.connectAccount ?? tianwenNextWorkConnect;
  const ensureKnowledgeBase = deps.ensureKnowledgeBase ?? ensureNextWorkKb;
  const getEnvironment = deps.getEnvironment ?? (() => process.env);
  const getAppProfile = deps.getAppProfile ?? (() => APP_PROFILE);
  const now = deps.now ?? (() => new Date());
  const pendingByOwner = new Map<string, Promise<TianwenAutoConnectResult>>();
  let scheduledTimer: ReturnType<typeof setTimeout> | undefined;
  let scheduleGeneration = 0;

  const connectCurrentUser = async (baseUrl?: string): Promise<TianwenAutoConnectResult> => {
    const store = deps.getStore();
    const ownerKey = deps.getAccountOwnerKey();
    const tokens = store.get<{ accessToken?: string }>('auth_tokens');
    const accessToken = tokens?.accessToken?.trim() ?? '';

    if (!accessToken) {
      throw new Error('KoniKoni login token is not ready');
    }
    if (ownerKey === LOCAL_ACCOUNT_OWNER_KEY) {
      throw new Error('KoniKoni account identity is not ready');
    }

    const environment = getEnvironment();
    const environmentBaseUrl = environment[TIANWEN_BASE_URL_ENV]?.trim();
    const existing = getTianwenConfig(store, ownerKey);
    const resolvedBaseUrl = normalizeBaseUrl(
      baseUrl || environmentBaseUrl || resolveProfileBaseUrl(environment, getAppProfile()),
    );
    const pendingKey = `${ownerKey}:${resolvedBaseUrl}`;
    const pending = pendingByOwner.get(pendingKey);
    if (pending) return pending;

    const operation = (async (): Promise<TianwenAutoConnectResult> => {
      let completedConfig: TianwenConfig | undefined;
      let createdUser = false;
      let createdTenant = false;
      const existingMatchesEnvironment = existing?.apiKey
        && normalizeBaseUrl(existing.baseUrl || TIANWEN_DEFAULT_BASE_URL) === resolvedBaseUrl;

      if (existingMatchesEnvironment) {
        try {
          const kbId = await ensureKnowledgeBase({ ...existing, baseUrl: resolvedBaseUrl });
          // 只刷新绑定信息，保留用户的知识库偏好（自动入库、自动冲突检查）。
          completedConfig = {
            ...existing,
            baseUrl: resolvedBaseUrl,
            kbId,
          };
        } catch (error) {
          console.warn('[Tianwen] Existing login connection is unavailable; reconnecting', error);
        }
      }

      if (!completedConfig) {
        const connection = await connectAccount(accessToken, resolvedBaseUrl);
        const pendingConfig: TianwenConfig = {
          apiKey: connection.apiKey,
          baseUrl: resolvedBaseUrl,
          // 重连/换环境只重建绑定，保留用户的知识库偏好（默认：自动入库开、自动冲突检查关）。
          autoUpload: existing?.autoUpload !== false,
          autoConflictCheck: existing?.autoConflictCheck === true,
          tianwenUserId: connection.userId,
          tianwenTenantId: connection.tenantId,
          tianwenTenantName: connection.tenantName,
          boundAt: now().toISOString(),
        };
        const kbId = await ensureKnowledgeBase(pendingConfig);
        completedConfig = { ...pendingConfig, kbId };
        createdUser = connection.createdUser;
        createdTenant = connection.createdTenant;
      }

      if (deps.getAccountOwnerKey() !== ownerKey) {
        throw new Error('KoniKoni account changed while knowledge base was initializing');
      }

      setTianwenConfig(store, ownerKey, completedConfig);
      const syncResult = await deps.syncOpenClawConfig({
        reason: 'knowledge-base:auto-connect',
        restartGatewayIfRunning: true,
        expectedImpact: OpenClawConfigImpact.Restart,
      });
      if (!syncResult.success) {
        console.warn('[Tianwen] Knowledge-base tool config sync did not complete');
      }

      return { config: completedConfig, createdUser, createdTenant };
    })();

    pendingByOwner.set(pendingKey, operation);
    try {
      return await operation;
    } finally {
      if (pendingByOwner.get(pendingKey) === operation) {
        pendingByOwner.delete(pendingKey);
      }
    }
  };

  const schedule = (reason: string): void => {
    scheduleGeneration += 1;
    const generation = scheduleGeneration;
    if (scheduledTimer) {
      clearTimeout(scheduledTimer);
    }
    scheduledTimer = setTimeout(() => {
      scheduledTimer = undefined;
      // 登录态只有在 store 就绪后才读得到。本回调按 settle 延迟触发，调用方
      // （启动恢复 / 登录写入）不保证此刻 initStore() 已完成；读不到就放弃这一轮，
      // 由后续登录写入重新调度。异常绝不能逃出定时器 —— 那会落到主进程的全局
      // uncaughtException（只打日志、不中断启动），把真实故障藏成噪声。
      try {
        const store = deps.getStore();
        const tokens = store.get<{ accessToken?: string }>('auth_tokens');
        if (!tokens?.accessToken?.trim() || deps.getAccountOwnerKey() === LOCAL_ACCOUNT_OWNER_KEY) {
          console.debug(
            `[Tianwen] Automatic knowledge-base connection skipped: login state is not ready (${reason})`,
          );
          return;
        }
        if (!hasCurrentAccountIdentity(store)) {
          console.debug(
            `[Tianwen] Automatic knowledge-base connection skipped: account identity is not ready (${reason})`,
          );
          return;
        }

        void (async () => {
          for (let attempt = 0; attempt <= AUTO_CONNECT_RETRY_DELAYS_MS.length; attempt += 1) {
            if (generation !== scheduleGeneration) return;

            try {
              await connectCurrentUser();
              return;
            } catch (error) {
              const retryDelay = AUTO_CONNECT_RETRY_DELAYS_MS[attempt];
              if (retryDelay === undefined) {
                console.warn(
                  `[Tianwen] Automatic knowledge-base connection failed (${reason})`,
                  error,
                );
                return;
              }

              console.warn(
                `[Tianwen] Automatic knowledge-base connection attempt ${attempt + 1} failed; retrying in ${retryDelay}ms (${reason})`,
                error,
              );
              await new Promise<void>((resolve) => setTimeout(resolve, retryDelay));

              const currentStore = deps.getStore();
              const currentTokens = currentStore.get<{ accessToken?: string }>('auth_tokens');
              if (
                generation !== scheduleGeneration
                || !currentTokens?.accessToken?.trim()
                || deps.getAccountOwnerKey() === LOCAL_ACCOUNT_OWNER_KEY
                || !hasCurrentAccountIdentity(currentStore)
              ) {
                return;
              }
            }
          }
        })().catch((error: unknown) => {
          // 重试分支里的 store 读取等异步段若再失败，也只告警，不产生未处理拒绝。
          console.warn(
            `[Tianwen] Automatic knowledge-base connection task failed (${reason})`,
            error,
          );
        });
      } catch (error) {
        console.warn(
          `[Tianwen] Automatic knowledge-base connection deferred: local store is not ready (${reason})`,
          error,
        );
      }
    }, LOGIN_STATE_SETTLE_DELAY_MS);
  };

  return { connectCurrentUser, schedule };
}
