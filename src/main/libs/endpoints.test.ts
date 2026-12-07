import { readFileSync } from 'node:fs';

import { afterEach, expect, test, vi } from 'vitest';

import { EnterpriseAuthEndpoint } from '../../shared/auth/enterpriseAuth';
import type { SqliteStore } from '../sqliteStore';
import { getAppBackendBaseUrl, getEnterpriseRefreshTokenUrl, refreshEndpointsTestMode } from './endpoints';

vi.mock('electron', () => ({ app: { isPackaged: false } }));
vi.mock('../appConstants', () => ({ APP_PROFILE: 'dev' }));

afterEach(() => vi.unstubAllEnvs());

test.each([
  ['test', 'https://zs-admin-test.maas.com.cn', 'https://konikoni-server-test.zoellent.com'],
  ['prod', 'https://zs-admin.maas.com.cn', 'https://konikoni-server.zoellent.com'],
])('enterprise refresh and account APIs ignore model endpoints in %s', (environment, adminOrigin, appOrigin) => {
  vi.stubEnv('NEXTWORK_API_ENV', environment);
  refreshEndpointsTestMode({ get: () => ({ apiUrl: 'https://models.example.test' }) } as unknown as SqliteStore);
  const token = 'test-refresh+/=&?#中文';
  const url = new URL(getEnterpriseRefreshTokenUrl(token));

  expect(url.origin).toBe(adminOrigin);
  expect(url.pathname).toBe(EnterpriseAuthEndpoint.RefreshToken);
  expect([...url.searchParams]).toEqual([['refreshToken', token]]);
  expect(url.hash).toBe('');
  expect(getAppBackendBaseUrl()).toBe(appOrigin);
});

// 2026-11-04：GetProfileSummary / ClaimCreditsFinalReward 两个 IPC 已整体删除
//（后端定案：/api/user/profile-summary 与 credits-reset-campaign 路由不存在，
// 保留只会往 New-API 域名刷 401）。原「stays on the account backend」用例改为
// 锁「不再有这两个 handler」。
test.each(['GetProfileSummary', 'ClaimCreditsFinalReward'])('%s handler stays deleted', channel => {
  const source = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');
  expect(source).not.toContain(`ipcMain.handle(AuthIpcChannel.${channel},`);
});

test('main process wires the verified enterprise refresh endpoint', () => {
  const source = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');
  expect(source).toContain('getRefreshUrl: getEnterpriseRefreshTokenUrl,');
  expect(source).not.toContain('/admin-api/system/auth/refresh`');
});
