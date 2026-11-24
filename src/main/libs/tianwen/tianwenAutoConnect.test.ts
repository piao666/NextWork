import { describe, expect, test, vi } from 'vitest';

import type { TianwenConfig } from '../../../shared/tianwen/constants';
import type { SqliteStore } from '../../sqliteStore';
import { createTianwenAutoConnector } from './tianwenAutoConnect';
import { getTianwenConfig } from './tianwenConfigStore';

function createStore(initial: Record<string, unknown> = {}): SqliteStore {
  const values = new Map(Object.entries(initial));
  return {
    get: <T>(key: string): T | undefined => values.get(key) as T | undefined,
    set: (key: string, value: unknown): void => {
      values.set(key, value);
    },
    delete: (key: string): void => {
      values.delete(key);
    },
  } as SqliteStore;
}

const connection = {
  userId: 'user-1',
  tenantId: 'tenant-1',
  tenantName: 'Workspace',
  apiKey: 'sk-created',
  createdUser: true,
  createdTenant: true,
};

describe('tianwenAutoConnect', () => {
  test('waits until both the login token and account identity are ready', async () => {
    vi.useFakeTimers();
    try {
      const store = createStore();
      const connectAccount = vi.fn();
      const connector = createTianwenAutoConnector({
        getStore: () => store,
        getAccountOwnerKey: () => 'local',
        syncOpenClawConfig: vi.fn(),
        connectAccount,
      });

      connector.schedule('test');
      await vi.runAllTimersAsync();

      expect(connectAccount).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test('defers without throwing or rejecting when the local store is not ready', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const connectAccount = vi.fn();
      const connector = createTianwenAutoConnector({
        getStore: () => {
          throw new Error('Store not initialized. Call initStore() first.');
        },
        getAccountOwnerKey: () => 'account:13100000000',
        syncOpenClawConfig: vi.fn(),
        connectAccount,
      });

      connector.schedule('startup-session-restore');
      // 定时器回调里的异常若逃逸，runAllTimersAsync 会把它们重新抛出。
      await vi.runAllTimersAsync();

      expect(connectAccount).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('local store is not ready'),
        expect.any(Error),
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  test('coalesces login writes and uses the settled account identity', async () => {
    vi.useFakeTimers();
    try {
      const store = createStore({
        auth_tokens: { accessToken: 'nextwork-token' },
        auth_user: { phone: '13100000000' },
      });
      let ownerKey = 'account:previous';
      const connectAccount = vi.fn().mockResolvedValue(connection);
      const connector = createTianwenAutoConnector({
        getStore: () => store,
        getAccountOwnerKey: () => ownerKey,
        syncOpenClawConfig: vi.fn().mockResolvedValue({ success: true, changed: true }),
        connectAccount,
        ensureKnowledgeBase: vi.fn().mockResolvedValue('kb-nextwork'),
      });

      connector.schedule('tokens-saved');
      ownerKey = 'account:current';
      connector.schedule('user-saved');
      await vi.runAllTimersAsync();

      expect(connectAccount).toHaveBeenCalledTimes(1);
      expect(getTianwenConfig(store, 'account:previous')).toBeUndefined();
      expect(getTianwenConfig(store, 'account:current')?.kbId).toBe('kb-nextwork');
    } finally {
      vi.useRealTimers();
    }
  });

  test('provisions the account and managed knowledge base once for concurrent login events', async () => {
    const store = createStore({
      auth_tokens: { accessToken: 'nextwork-token' },
      auth_user: { phone: '13100000000' },
    });
    const connectAccount = vi.fn().mockResolvedValue(connection);
    const ensureKnowledgeBase = vi.fn().mockResolvedValue('kb-nextwork');
    const syncOpenClawConfig = vi.fn().mockResolvedValue({ success: true, changed: true });
    const connector = createTianwenAutoConnector({
      getStore: () => store,
      getAccountOwnerKey: () => 'account:13100000000',
      syncOpenClawConfig,
      connectAccount,
      ensureKnowledgeBase,
      getEnvironment: () => ({ NEXTWORK_TIANWEN_BASE_URL: 'https://kb.dev/api/v1/' }),
      now: () => new Date('2026-10-29T10:00:00.000Z'),
    });

    const [first, second] = await Promise.all([
      connector.connectCurrentUser(),
      connector.connectCurrentUser(),
    ]);

    expect(first).toEqual(second);
    expect(connectAccount).toHaveBeenCalledTimes(1);
    expect(connectAccount).toHaveBeenCalledWith('nextwork-token', 'https://kb.dev/api/v1');
    expect(ensureKnowledgeBase).toHaveBeenCalledTimes(1);
    expect(getTianwenConfig(store, 'account:13100000000')).toMatchObject({
      apiKey: 'sk-created',
      kbId: 'kb-nextwork',
      baseUrl: 'https://kb.dev/api/v1',
      autoUpload: true,
      boundAt: '2026-10-29T10:00:00.000Z',
    });
    expect(syncOpenClawConfig).toHaveBeenCalledTimes(1);
  });

  test('retries a transient login-time connection failure', async () => {
    vi.useFakeTimers();
    try {
      const store = createStore({
        auth_tokens: { accessToken: 'nextwork-token' },
        auth_user: { phone: '13100000000' },
      });
      const connectAccount = vi.fn()
        .mockRejectedValueOnce(new Error('temporary service error'))
        .mockResolvedValue(connection);
      const connector = createTianwenAutoConnector({
        getStore: () => store,
        getAccountOwnerKey: () => 'account:13100000000',
        syncOpenClawConfig: vi.fn().mockResolvedValue({ success: true, changed: true }),
        connectAccount,
        ensureKnowledgeBase: vi.fn().mockResolvedValue('kb-nextwork'),
      });

      connector.schedule('startup');
      await vi.runAllTimersAsync();

      expect(connectAccount).toHaveBeenCalledTimes(2);
      expect(getTianwenConfig(store, 'account:13100000000')?.kbId).toBe('kb-nextwork');
    } finally {
      vi.useRealTimers();
    }
  });

  test('uses the development knowledge-base service for a development-profile user', async () => {
    const store = createStore({ auth_tokens: { accessToken: 'nextwork-token' } });
    const connectAccount = vi.fn().mockResolvedValue(connection);
    const connector = createTianwenAutoConnector({
      getStore: () => store,
      getAccountOwnerKey: () => 'account:user-1',
      syncOpenClawConfig: vi.fn().mockResolvedValue({ success: true, changed: true }),
      connectAccount,
      ensureKnowledgeBase: vi.fn().mockResolvedValue('kb-nextwork'),
      getEnvironment: () => ({ NEXTWORK_API_ENV: 'test' }),
      getAppProfile: () => 'dev',
    });

    await connector.connectCurrentUser();

    expect(connectAccount).toHaveBeenCalledWith(
      'nextwork-token',
      'https://ai-kb-dev.maas.com.cn/api/v1',
    );
  });

  test('uses the development knowledge-base service for a test-package user', async () => {
    const store = createStore({ auth_tokens: { accessToken: 'nextwork-token' } });
    const connectAccount = vi.fn().mockResolvedValue(connection);
    const connector = createTianwenAutoConnector({
      getStore: () => store,
      getAccountOwnerKey: () => 'account:user-1',
      syncOpenClawConfig: vi.fn().mockResolvedValue({ success: true, changed: true }),
      connectAccount,
      ensureKnowledgeBase: vi.fn().mockResolvedValue('kb-nextwork'),
      getEnvironment: () => ({ NEXTWORK_API_ENV: 'test' }),
      getAppProfile: () => 'test',
    });

    await connector.connectCurrentUser();

    expect(connectAccount).toHaveBeenCalledWith(
      'nextwork-token',
      'https://ai-kb-dev.maas.com.cn/api/v1',
    );
  });

  test('reuses a valid account-scoped connection without requesting another API key', async () => {
    const existing: TianwenConfig = {
      apiKey: 'sk-existing',
      kbId: 'kb-existing',
      baseUrl: 'https://kb.example/api/v1',
      autoUpload: false,
    };
    const store = createStore({
      auth_tokens: { accessToken: 'nextwork-token' },
      'tianwen_config:account:user-1': existing,
    });
    const connectAccount = vi.fn();
    const ensureKnowledgeBase = vi.fn().mockResolvedValue('kb-existing');
    const connector = createTianwenAutoConnector({
      getStore: () => store,
      getAccountOwnerKey: () => 'account:user-1',
      syncOpenClawConfig: vi.fn().mockResolvedValue({ success: true, changed: false }),
      connectAccount,
      ensureKnowledgeBase,
      getEnvironment: () => ({ NEXTWORK_TIANWEN_BASE_URL: 'https://kb.example/api/v1' }),
    });

    const result = await connector.connectCurrentUser();

    expect(connectAccount).not.toHaveBeenCalled();
    expect(ensureKnowledgeBase).toHaveBeenCalledWith(existing);
    expect(result.config).toMatchObject({
      apiKey: 'sk-existing',
      kbId: 'kb-existing',
      // 用户关掉「自动入库」后，重启重连不得被强制打开。
      autoUpload: false,
    });
  });

  test('reconnecting preserves the account knowledge-base preferences', async () => {
    const store = createStore({
      auth_tokens: { accessToken: 'nextwork-token' },
      'tianwen_config:account:user-1': {
        apiKey: 'sk-stale',
        kbId: 'kb-stale',
        baseUrl: 'https://old.example/api/v1',
        autoUpload: false,
        autoConflictCheck: true,
      },
    });
    const connectAccount = vi.fn().mockResolvedValue(connection);
    const connector = createTianwenAutoConnector({
      getStore: () => store,
      getAccountOwnerKey: () => 'account:user-1',
      syncOpenClawConfig: vi.fn().mockResolvedValue({ success: true, changed: true }),
      connectAccount,
      ensureKnowledgeBase: vi.fn().mockResolvedValue('kb-reconnected'),
      getEnvironment: () => ({ NEXTWORK_TIANWEN_BASE_URL: 'https://kb.example/api/v1' }),
    });

    const result = await connector.connectCurrentUser();

    // baseUrl 与当前环境不一致 → 重新连接，但账号偏好照旧。
    expect(connectAccount).toHaveBeenCalledTimes(1);
    expect(result.config).toMatchObject({
      apiKey: 'sk-created',
      kbId: 'kb-reconnected',
      autoUpload: false,
      autoConflictCheck: true,
    });
    expect(getTianwenConfig(store, 'account:user-1')).toMatchObject({
      autoUpload: false,
      autoConflictCheck: true,
    });
  });

  test('does not save credentials after the user changes accounts mid-connection', async () => {
    const store = createStore({ auth_tokens: { accessToken: 'nextwork-token' } });
    let ownerKey = 'account:first';
    const connector = createTianwenAutoConnector({
      getStore: () => store,
      getAccountOwnerKey: () => ownerKey,
      syncOpenClawConfig: vi.fn(),
      connectAccount: vi.fn().mockImplementation(async () => {
        ownerKey = 'account:second';
        return connection;
      }),
      ensureKnowledgeBase: vi.fn().mockResolvedValue('kb-nextwork'),
    });

    await expect(connector.connectCurrentUser()).rejects.toThrow('account changed');
    expect(getTianwenConfig(store, 'account:first')).toBeUndefined();
    expect(getTianwenConfig(store, 'account:second')).toBeUndefined();
  });
});
