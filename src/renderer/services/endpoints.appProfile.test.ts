import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/**
 * 渲染进程的环境身份必须听主进程的（2026-10-13 现场）。
 *
 * 渲染进程自己算那份：打包后构建期烘焙的 APP_PROFILE 是空串 → 兜底
 * `import.meta.env.DEV ? 'dev' : 'prod'` → 恒 'prod'，再叠加上本地持久化的
 * `config.app.testMode`，同一份包会在不同启动里打到不同域名。test 包拿测试环境
 * 的 token 打生产 `enterprise/logo` → 401 → 强制登出 → 主进程清空凭证 → 定时任务
 * 报「模型凭证未同步成功」。
 *
 * 这里守两条边界：注入值压过任何本地状态；没有注入时才回落旧行为。
 * `APP_PROFILE` 在模块**加载时**求值，所以每个用例都要 resetModules 后重新 import。
 */

const state = vi.hoisted(() => ({ persistedTestMode: undefined as boolean | undefined }));

vi.mock('./config', () => ({
  configService: {
    getConfig: () => ({ app: { testMode: state.persistedTestMode } }),
  },
}));

const TEST_CASCADE_URL = 'https://konikoni-server-test.zoellent.com'
  + '/api/admin/digital-employee/primary-category/cascade';
const PROD_CASCADE_URL = 'https://konikoni-server.zoellent.com'
  + '/api/admin/digital-employee/primary-category/cascade';

/** 模拟 preload 注入的 `window.electron.appProfile`；undefined = 主进程没注入。 */
const setInjectedAppProfile = (appProfile: string | undefined): void => {
  // `globalThis.window` 的真实类型是 `Window & typeof globalThis`（其 electron 是完整
  // 的 IElectronAPI），这里只需要能塞一个 appProfile 进去，用 unknown 中转。
  const global = globalThis as unknown as { window?: { electron?: Record<string, unknown> } };
  global.window = global.window ?? {};
  if (appProfile === undefined) {
    delete global.window.electron;
    return;
  }
  global.window.electron = { ...global.window.electron, appProfile };
};

const loadEndpoints = async (injectedAppProfile: string | undefined) => {
  setInjectedAppProfile(injectedAppProfile);
  vi.resetModules();
  return import('./endpoints');
};

beforeEach(() => {
  // 构建期那两个环境变量不该掺和进来：用例只测注入值 + 持久化配置这两条链路。
  delete process.env.NEXTWORK_APP_PROFILE;
  delete process.env.NEXTWORK_API_ENV;
  state.persistedTestMode = undefined;
});

afterEach(() => {
  vi.resetModules();
  setInjectedAppProfile(undefined);
});

test('注入的 test 身份压过本地残留的 testMode=false', async () => {
  state.persistedTestMode = false;

  const { isTestModeEnabled, getEmployeeCascadeUrl } = await loadEndpoints('test');

  expect(isTestModeEnabled()).toBe(true);
  expect(getEmployeeCascadeUrl()).toBe(TEST_CASCADE_URL);
});

test('注入的 prod 身份无视本地残留的 testMode=true', async () => {
  state.persistedTestMode = true;

  const { isTestModeEnabled, getEmployeeCascadeUrl } = await loadEndpoints('prod');

  expect(isTestModeEnabled()).toBe(false);
  expect(getEmployeeCascadeUrl()).toBe(PROD_CASCADE_URL);
});

test('没有注入时回落持久化 testMode，旧行为不变', async () => {
  state.persistedTestMode = true;

  const { isTestModeEnabled } = await loadEndpoints(undefined);

  expect(isTestModeEnabled()).toBe(true);
});