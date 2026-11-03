import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false } }));
vi.mock('../appConstants', () => ({ APP_PROFILE: 'dev' }));

import { getNextclawAuthRefreshUrl } from './endpoints';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('enterprise auth refresh endpoint', () => {
  test.each([
    ['test', 'https://zs-admin-test.maas.com.cn'],
    ['prod', 'https://zs-admin.maas.com.cn'],
  ])('uses the %s auth origin and the query-parameter contract', (environment, origin) => {
    vi.stubEnv('NEXTWORK_API_ENV', environment);
    const refreshToken = 'synthetic-refresh+/=&? value';
    const url = new URL(getNextclawAuthRefreshUrl(refreshToken));

    expect(url.origin).toBe(origin);
    expect(url.pathname).toBe('/admin-api/system/auth/refresh-token');
    expect(url.searchParams.get('refreshToken')).toBe(refreshToken);
    expect([...url.searchParams.keys()]).toEqual(['refreshToken']);
  });
});
