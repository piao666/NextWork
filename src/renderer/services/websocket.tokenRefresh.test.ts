import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  configs: [] as Array<Record<string, any>>,
}));

vi.mock('./endpoints', () => ({ getWebSocketUrl: () => 'wss://example.test/ws' }));
vi.mock('@stomp/stompjs', () => ({ Client: class {
  active = false;
  reconnectDelay = 0;
  connected = false;
  brokerURL = '';
  constructor(config: Record<string, any>) { mocks.configs.push(config); }
  activate() { this.active = true; }
  deactivate() { this.active = false; return Promise.resolve(); }
  subscribe() { /* noop */ }
} }));

import { websocketService } from './websocket';

const getAccessToken = vi.fn<() => Promise<string | null>>();

beforeEach(() => {
  mocks.configs.length = 0;
  getAccessToken.mockReset();
  (globalThis as any).window = { electron: { auth: { getAccessToken } } };
});

afterEach(() => {
  websocketService.disconnect();
  delete (globalThis as any).window;
});

describe('WebSocket token refresh on (re)connect', () => {
  // 主进程 passive refresh 之后不会把新 token 推给渲染层，渲染层手里可能
  // 还是启动时那份旧 token。若不在这里换掉，每次启动都要先失败 5 次、
  // 等会话探测兜底才连得上。
  test('rewrites brokerURL with the latest token from the main process', async () => {
    websocketService.connect('stale-token');
    const config = mocks.configs[0];
    const client = { brokerURL: 'wss://example.test/ws?token=stale-token' };

    getAccessToken.mockResolvedValue('fresh-token');
    await config.beforeConnect(client);

    expect(getAccessToken).toHaveBeenCalledTimes(1);
    expect(client.brokerURL).toBe('wss://example.test/ws?token=fresh-token');
  });

  test('keeps the current URL when the main process has no token yet', async () => {
    websocketService.connect('stale-token');
    const config = mocks.configs[0];
    const client = { brokerURL: 'wss://example.test/ws?token=stale-token' };

    getAccessToken.mockResolvedValue(null);
    await config.beforeConnect(client);

    expect(client.brokerURL).toBe('wss://example.test/ws?token=stale-token');
  });

  test('keeps the current URL when the IPC call throws', async () => {
    websocketService.connect('stale-token');
    const config = mocks.configs[0];
    const client = { brokerURL: 'wss://example.test/ws?token=stale-token' };

    getAccessToken.mockRejectedValue(new Error('ipc down'));
    await config.beforeConnect(client);

    expect(client.brokerURL).toBe('wss://example.test/ws?token=stale-token');
  });
});
