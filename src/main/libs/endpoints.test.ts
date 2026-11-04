import { readFileSync } from 'node:fs';

import { afterEach, expect, test, vi } from 'vitest';

import { EnterpriseAuthEndpoint } from '../../shared/auth/enterpriseAuth';
import type { SqliteStore } from '../sqliteStore';
import { getAppBackendBaseUrl, getEnterpriseRefreshTokenUrl, refreshEndpointsTestMode } from './endpoints';

vi.mock('electron', () => ({ app: { isPackaged: false } }));
vi.mock('../appConstants', () => ({ APP_PROFILE: 'dev' }));

afterEach(() => vi.unstubAllEnvs());

test.each([
  ['test', 'https://zs-admin-test.maas.com.cn', 'https://nextclaw-server-test.maas.com.cn'],
  ['prod', 'https://zs-admin.maas.com.cn', 'https://nextclaw-server.maas.com.cn'],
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

test.each(['GetProfileSummary', 'ClaimCreditsFinalReward'])('%s stays on the account backend', channel => {
  const source = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');
  const handler = source.split(`ipcMain.handle(AuthIpcChannel.${channel},`)[1]?.split('ipcMain.handle(')[0];
  expect(handler).toBeDefined();
  expect(handler).toContain('getAppBackendBaseUrl()');
  expect(handler).not.toContain('getServerApiBaseUrl()');
});

test('main process wires the verified enterprise refresh endpoint', () => {
  const source = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');
  expect(source).toContain('getRefreshUrl: getEnterpriseRefreshTokenUrl,');
  expect(source).not.toContain('/admin-api/system/auth/refresh`');
});
