import { afterEach, describe, expect, test, vi } from 'vitest';

/**
 * 环境证据是**排查「环境被打错」唯一的一手材料**：2026-10-13 那次 test 包把请求打到
 * 生产域名、401 强制登出、定时任务因此没有凭证，现场只能靠从日志里反推主进程与渲染
 * 进程两套口径打架。这里的断言守着两件事：身份/端点确实写进去了，以及**白名单之外
 * 的环境变量一个都不许夹带**（token / apiKey 都可能躺在进程环境里）。
 */
vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.0.3',
    isPackaged: true,
    getPath: (name: string) => `/tmp/nextwork/${name}`,
  },
}));

vi.mock('../libs/endpoints', () => ({
  isTestModeEnabled: () => true,
  isEnterpriseAuthTestMode: () => true,
  getAppBackendBaseUrl: () => 'https://konikoni-server-test.zoellent.com',
  // 探针自己炸掉时，这一项要变成可读的失败标记，不能让整个导出失败。
  getServerApiBaseUrl: () => {
    throw new Error('store not ready');
  },
}));

const { collectEnvironmentEvidence, readEnvironmentVariables } = await import('./environment');

const touchedEnvKeys: string[] = [];

const setEnv = (key: string, value: string): void => {
  touchedEnvKeys.push(key);
  process.env[key] = value;
};

afterEach(() => {
  while (touchedEnvKeys.length > 0) {
    delete process.env[touchedEnvKeys.pop() as string];
  }
});

describe('readEnvironmentVariables', () => {
  test('only whitelisted keys ride along', () => {
    setEnv('NEXTWORK_API_ENV', 'test');
    setEnv('LOBSTERAI_API_KEY', 'sk-should-never-ship');
    setEnv('NEXTWORK_TOKEN', 'token-should-never-ship');

    const picked = readEnvironmentVariables();

    expect(picked.NEXTWORK_API_ENV).toBe('test');
    expect(picked).not.toHaveProperty('LOBSTERAI_API_KEY');
    expect(picked).not.toHaveProperty('NEXTWORK_TOKEN');
  });

  test('empty values are omitted rather than written as blanks', () => {
    setEnv('NEXTWORK_APP_PROFILE', '');
    expect(readEnvironmentVariables()).not.toHaveProperty('NEXTWORK_APP_PROFILE');
  });
});

describe('collectEnvironmentEvidence', () => {
  test('writes environment.json with the resolved profile and endpoints', () => {
    const result = collectEnvironmentEvidence();

    expect(result.sections).toEqual([
      expect.objectContaining({ name: 'environment', status: 'ok' }),
    ]);

    const entry = result.entries.find(item => item.archiveName === 'environment.json');
    expect(entry).toBeDefined();
    const parsed = JSON.parse(entry?.content ?? '{}') as Record<string, any>;

    expect(parsed.profile.appProfile).toBeTruthy();
    expect(parsed.profile.appName).toBeTruthy();
    expect(parsed.runtime.isPackaged).toBe(true);
    // `process.versions.electron` only exists in the Electron runtime; under
    // vitest's node environment it is undefined and JSON.stringify drops the key.
    expect(parsed.runtime.node).toBeTypeOf('string');
    expect(parsed.endpoints.isTestMode).toBe(true);
    expect(parsed.endpoints.appBackendBaseUrl).toBe('https://konikoni-server-test.zoellent.com');
  });

  test('a throwing endpoint probe is recorded, not propagated', () => {
    const entry = collectEnvironmentEvidence()
      .entries.find(item => item.archiveName === 'environment.json');
    const parsed = JSON.parse(entry?.content ?? '{}') as Record<string, any>;

    expect(String(parsed.endpoints.serverApiBaseUrl)).toContain('<failed:');
  });
});