import {
  type AuthSessionChangedEvent,
  AuthSessionChangeReason,
  AuthSessionStatus,
} from '@shared/auth/constants';
import { EnterpriseAuthCode, EnterpriseAuthStorageKey } from '@shared/auth/enterpriseAuth';
import { EnterprisePaymentMethod } from '@shared/enterpriseAccount/constants';
import type { EnterprisePaymentConfig } from '@shared/enterpriseAccount/types';
import { ProviderName } from '@shared/providers';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { store } from '../store';
import { setLoggedIn } from '../store/slices/authSlice';
import { logout, type UserInfo } from '../store/slices/loginSlice';
import {
  authService,
  canEnterAppAfterModelSync,
  mapAvailableServerModelsToModels,
  mapPricingCatalogTextModelsToServerModels,
  mapPricingCatalogToPublicServerModels,
} from './auth';
import { getEnterpriseContractCreditUrl } from './endpoints';
import { localStore } from './store';
import { websocketService } from './websocket';

describe('enterprise payment configuration restoration', () => {
  afterEach(() => {
    store.dispatch(logout());
  });

  const restoreEnterprise = async (
    cached: EnterprisePaymentConfig | undefined,
    remote: unknown,
    options: { userInfo?: Partial<UserInfo>; ok?: boolean } = {},
  ) => {
    const userInfo: UserInfo = {
      id: '1024',
      phone: '',
      deptId: '216',
      enterpriseId: 216,
      enterpriseName: 'Enterprise',
      userName: 'Employee',
      nickname: 'Employee',
      role: 'Member',
      roleId: 1,
      token: 'restore-token',
      refreshToken: 'restore-refresh-token',
      paymentConfig: cached,
      ...options.userInfo,
    };
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(localStore, 'getItem').mockResolvedValue({ isLoggedIn: true, userInfo });
    const persist = vi.spyOn(localStore, 'setItem').mockResolvedValue(undefined);
    vi.spyOn(websocketService, 'connect').mockImplementation(() => {});
    vi.spyOn(websocketService, 'disconnect').mockImplementation(() => {});
    vi.spyOn(authService as unknown as { loadServerModels: () => Promise<boolean> }, 'loadServerModels')
      .mockResolvedValue(true);
    vi.spyOn(authService, 'fetchProfileSummary').mockResolvedValue(undefined);
    vi.spyOn(authService, 'refreshQuota').mockResolvedValue(undefined);
    vi.spyOn(authService, 'refreshAuthState').mockResolvedValue({ isLoggedIn: true, user: null, quota: null });
    const fetch = vi.fn().mockResolvedValue({
      ok: options.ok ?? true,
      status: options.ok === false ? 503 : 200,
      data: { code: EnterpriseAuthCode.Success, data: remote },
    });
    const subscribe = () => vi.fn();
    vi.stubGlobal('window', {
      electron: {
        api: { fetch },
        store: { set: vi.fn().mockResolvedValue(undefined) },
        auth: {
          onCallback: subscribe,
          onSessionChanged: subscribe,
          onLifecycleEvent: subscribe,
          onQuotaChanged: subscribe,
        },
        window: { onStateChanged: subscribe },
      },
    });
    await authService.init();
    return { fetch, persist };
  };

  test('loads postpaid configuration for a previously saved session without payment fields', async () => {
    const paymentConfig = { paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: false };
    const { fetch, persist } = await restoreEnterprise(undefined, {
      paymentMethod: EnterprisePaymentMethod.Postpaid,
      creditLimit: 10000,
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      url: getEnterpriseContractCreditUrl(216),
    }));
    expect(store.getState().login.userInfo?.paymentConfig).toEqual(paymentConfig);
    expect(persist).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      userInfo: expect.objectContaining({ paymentConfig }),
    }));
  });

  test('refreshes a saved postpaid session when no active postpaid contract matches', async () => {
    const paymentConfig = { paymentMethod: EnterprisePaymentMethod.Prepaid, showComputeBalance: true };
    const { persist } = await restoreEnterprise({ paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: false }, null);
    expect(store.getState().login.userInfo?.paymentConfig).toEqual(paymentConfig);
    expect(persist).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      userInfo: expect.objectContaining({ paymentConfig }),
    }));
  });

  test('retains known postpaid configuration if the payment service is unavailable', async () => {
    const paymentConfig = { paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: false };
    await restoreEnterprise(paymentConfig, null, { ok: false });
    expect(store.getState().login.isLoggedIn).toBe(true);
    expect(store.getState().login.userInfo?.paymentConfig).toEqual(paymentConfig);
  });

  test('does not mistake missing contract data for a successful no-contract response', async () => {
    const paymentConfig = { paymentMethod: EnterprisePaymentMethod.Postpaid, showComputeBalance: false };
    await restoreEnterprise(paymentConfig, undefined);
    expect(store.getState().login.userInfo?.paymentConfig).toEqual(paymentConfig);
  });

  test('uses the login department ID even when an internal enterprise ID differs', async () => {
    const { fetch } = await restoreEnterprise(undefined, null, { userInfo: { enterpriseId: 300 } });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      url: getEnterpriseContractCreditUrl(216),
    }));
  });

  test('does not require an additional enterprise ID field in the login session', async () => {
    const { fetch } = await restoreEnterprise(undefined, null, { userInfo: { enterpriseId: undefined } });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      url: getEnterpriseContractCreditUrl(216),
    }));
  });
});

describe('model sync login gate', () => {
  test('allows entering the app only when models were loaded', () => {
    expect(canEnterAppAfterModelSync({ success: true, models: [{ modelId: 'glm-5.1' }] })).toBe(true);
    expect(canEnterAppAfterModelSync({ success: true, models: [] })).toBe(false);
    expect(canEnterAppAfterModelSync({ success: false })).toBe(false);
  });
});

describe('enterprise selection credential sync', () => {
  test('persists login tokens before saving NewAPI config can trigger engine sync', async () => {
    const credentials = { accessToken: 'test-access-token', refreshToken: 'test-refresh-token' };
    let tokensPersisted = false;
    const set = vi.fn().mockImplementation(async (key: string) => {
      if (key === EnterpriseAuthStorageKey.NewapiConfig) expect(tokensPersisted).toBe(true);
      await new Promise(resolve => setTimeout(resolve, 0));
      if (key === EnterpriseAuthStorageKey.Tokens) tokensPersisted = true;
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('window', {
      electron: {
        store: { set },
        api: { fetch: vi.fn().mockResolvedValue({
          ok: true,
          data: { code: 0, data: { userId: 405, ...credentials, expiresTime: 1799828580703 } },
        }) },
      },
    });
    vi.spyOn(authService, 'getEnterpriseBalance').mockResolvedValue({ success: true, balance: 100 });
    vi.spyOn(authService, 'getUserNewapiConfig').mockResolvedValue({
      success: true, apiKey: 'test-model-key', apiUrl: 'https://models.example.test',
    });
    vi.spyOn(websocketService, 'disconnect').mockImplementation(() => {});
    vi.spyOn(websocketService, 'connect').mockImplementation(() => {});

    const result = await authService.confirmEnterpriseSelection('test-pre-login-token', 187);

    expect(result.success).toBe(true);
    expect(set).toHaveBeenNthCalledWith(1, EnterpriseAuthStorageKey.Tokens, credentials);
    expect(set).toHaveBeenNthCalledWith(2, EnterpriseAuthStorageKey.NewapiConfig, {
      apiKey: 'test-model-key', apiUrl: 'https://models.example.test',
    });
    expect(set).toHaveBeenNthCalledWith(3, EnterpriseAuthStorageKey.UserConfig, expect.objectContaining({ isLoggedIn: true }));
  });

  test('does not save model credentials when persisting login tokens fails', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('window', {
      electron: {
        store: { set: vi.fn().mockRejectedValue(new Error('store unavailable')), get: vi.fn().mockResolvedValue(null) },
        api: { fetch: vi.fn().mockResolvedValue({
          ok: true,
          data: { code: 0, data: { userId: 405, accessToken: 'test-token', refreshToken: 'test-refresh', expiresTime: 1799828580703 } },
        }) },
      },
    });
    vi.spyOn(authService, 'getUserNewapiConfig').mockResolvedValue({ success: true, apiKey: 'model-key', apiUrl: 'https://models.example.test' });
    vi.spyOn(authService, 'getEnterpriseBalance').mockResolvedValue({ success: true, balance: 100 });
    const connect = vi.spyOn(websocketService, 'connect').mockImplementation(() => {});

    const result = await authService.confirmEnterpriseSelection('test-pre-login-token', 187);

    expect(result.success).toBe(false);
    expect(window.electron.store.set).toHaveBeenCalledExactlyOnceWith(EnterpriseAuthStorageKey.Tokens, {
      accessToken: 'test-token', refreshToken: 'test-refresh',
    });
    expect(connect).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  authService.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('pricing catalog model mapping', () => {
  test('maps public text models to locked server models', () => {
    const [model] = mapPricingCatalogTextModelsToServerModels([
      {
        modelId: 'qwen3.7-plus',
        modelName: 'Qwen3.7-Plus',
        provider: 'LobsterAI',
        providerLabel: 'LobsterAI Plan',
        description: 'Strong multimodal model',
        supportsImage: true,
        supportsThinking: true,
        contextWindow: 1_000_000,
        costMultiplier: 1.6,
        moreModel: true,
        iconUrl: 'https://example.com/model-light.png',
        iconUrlDark: 'https://example.com/model-dark.png',
      },
    ]);

    expect(model).toMatchObject({
      id: 'qwen3.7-plus',
      name: 'Qwen3.7-Plus',
      provider: 'LobsterAI Plan',
      providerKey: ProviderName.LobsteraiServer,
      isServerModel: true,
      accessible: false,
      description: 'Strong multimodal model',
      supportsImage: true,
      supportsThinking: true,
      contextWindow: 1_000_000,
      costMultiplier: 1.6,
      moreModel: true,
      iconUrl: 'https://example.com/model-light.png',
      iconUrlDark: 'https://example.com/model-dark.png',
    });
  });

  test('maps only textModels from the pricing catalog', () => {
    const models = mapPricingCatalogToPublicServerModels({
      textModels: [
        {
          modelId: 'MiniMax-M3',
          modelName: 'MiniMax M3',
        },
      ],
      imageModels: [
        {
          modelId: 'image-01',
          modelName: 'MiniMax-Image-01',
        },
      ],
      videoModels: [
        {
          modelId: 'happyhorse-1.0-i2v',
          modelName: 'HappyHorse',
        },
      ],
    });

    expect(models.map(model => model.id)).toEqual(['MiniMax-M3']);
    expect(models[0].accessible).toBe(false);
  });
});

describe('authenticated server model mapping', () => {
  test('preserves K3 runtime, modality, token, and agentic metadata', () => {
    const [model] = mapAvailableServerModelsToModels([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: true,
      supportsVideo: true,
      supportsThinking: true,
      supportsToolCalling: true,
      agenticReady: false,
      contextWindow: 1_048_576,
      maxTokens: 8_192,
      moreModel: true,
      accessible: true,
      iconUrl: 'https://example.com/model-light.png',
      iconUrlDark: 'https://example.com/model-dark.png',
    }]);

    expect(model).toMatchObject({
      id: 'kimi-k3-YoudaoInner',
      providerKey: ProviderName.LobsteraiServer,
      isServerModel: true,
      serverApiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: true,
      supportsVideo: true,
      supportsThinking: true,
      supportsToolCalling: true,
      agenticReady: false,
      contextWindow: 1_048_576,
      maxTokens: 8_192,
      moreModel: true,
      accessible: true,
      iconUrl: 'https://example.com/model-light.png',
      iconUrlDark: 'https://example.com/model-dark.png',
    });
  });
});

describe('login diagnostics', () => {
  test('persists renderer lifecycle logs without including the login URL', async () => {
    const fromRenderer = vi.fn();
    const loginResult = {
      success: true,
      redirectUrl: 'https://lobsterai.youdao.com/portal#/login?source=electron',
    };
    const login = vi.fn().mockResolvedValue(loginResult);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.stubGlobal('window', {
      electron: {
        api: {
          fetch: vi.fn().mockResolvedValue({
            ok: true,
            data: { data: { value: 'https://lobsterai.youdao.com/portal#/login' } },
          }),
        },
        auth: { login },
        log: { fromRenderer },
      },
    });

    await expect(authService.login()).resolves.toEqual(loginResult);

    expect(login).toHaveBeenCalledWith('https://lobsterai.youdao.com/portal#/login');
    expect(fromRenderer).toHaveBeenCalledWith(
      'info',
      'AuthService',
      expect.stringMatching(/^login attempt \d+ started$/),
    );
    expect(fromRenderer).toHaveBeenCalledWith(
      'info',
      'AuthService',
      expect.stringMatching(/^login attempt \d+ handed off to the system browser$/),
    );
    expect(fromRenderer.mock.calls.flat().join(' ')).not.toContain('lobsterai.youdao.com');
  });

  test('returns the IPC failure result without throwing and records a warning', async () => {
    const fromRenderer = vi.fn();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('window', {
      electron: {
        api: {
          fetch: vi.fn().mockResolvedValue({
            ok: true,
            data: { data: { value: 'https://lobsterai.youdao.com/portal#/login' } },
          }),
        },
        auth: { login: vi.fn().mockResolvedValue({ success: false, error: 'open failed' }) },
        log: { fromRenderer },
      },
    });

    await expect(authService.login()).resolves.toEqual({
      success: false,
      error: 'open failed',
    });

    expect(fromRenderer).toHaveBeenCalledWith(
      'warn',
      'AuthService',
      expect.stringMatching(/^login attempt \d+ could not open the system browser$/),
    );
  });
});

describe('auth state restoration', () => {
  const user = {
    yid: 'user@example.com',
    nickname: 'Lobster User',
    avatarUrl: null,
  };
  const quota = {
    planName: '专业',
    subscriptionStatus: 'active',
    creditsLimit: 1_000,
    creditsUsed: 100,
    creditsRemaining: 900,
  };

  test('preserves the current login snapshot for a temporary verification failure', async () => {
    store.dispatch(setLoggedIn({ user, quota }));
    vi.stubGlobal('window', {
      electron: {
        auth: {
          getUser: vi.fn().mockResolvedValue({
            success: false,
            status: AuthSessionStatus.TemporarilyUnavailable,
            hasCredentials: true,
            cachedUser: user,
          }),
        },
      },
    });

    const result = await authService.refreshAuthState({ clearOnFailure: true });

    expect(result.isLoggedIn).toBe(true);
    expect(store.getState().auth).toMatchObject({
      isLoggedIn: true,
      sessionStatus: AuthSessionStatus.TemporarilyUnavailable,
      user,
      quota,
    });
  });

  test('clears the current login snapshot for terminal expiration', async () => {
    store.dispatch(setLoggedIn({ user, quota }));
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn(),
      electron: {
        auth: {
          getUser: vi.fn().mockResolvedValue({
            success: false,
            status: AuthSessionStatus.Expired,
            hasCredentials: false,
          }),
          getPricingCatalog: vi.fn().mockResolvedValue({
            success: true,
            textModels: [],
          }),
        },
      },
    });

    const result = await authService.refreshAuthState({ clearOnFailure: true });

    expect(result.isLoggedIn).toBe(false);
    expect(store.getState().auth).toMatchObject({
      isLoggedIn: false,
      sessionStatus: AuthSessionStatus.Expired,
      user: null,
      quota: null,
    });
  });

  test('shows a re-login toast when the main process reports terminal expiration', async () => {
    const dispatchEvent = vi.fn();
    store.dispatch(setLoggedIn({ user, quota }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('window', {
      dispatchEvent,
      electron: {
        auth: {
          getPricingCatalog: vi.fn().mockResolvedValue({
            success: true,
            textModels: [],
          }),
        },
      },
    });

    const serviceWithSessionHandler = authService as unknown as {
      handleSessionChanged: (event: AuthSessionChangedEvent) => Promise<void>;
    };
    await serviceWithSessionHandler.handleSessionChanged({
      status: AuthSessionStatus.Expired,
      reason: AuthSessionChangeReason.RefreshRejected,
    });

    expect(store.getState().auth.sessionStatus).toBe(AuthSessionStatus.Expired);
    expect(dispatchEvent).toHaveBeenCalledOnce();
    const toastEvent = dispatchEvent.mock.calls[0][0] as CustomEvent<string>;
    expect(toastEvent.type).toBe('app:showToast');
    expect(toastEvent.detail).toContain('登录状态已过期');
  });
});
