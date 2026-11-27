import { ProviderName } from '@shared/providers';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { store } from '../store';
import { setAuthLoading, setLoggedOut } from '../store/slices/authSlice';
import { loginSuccess, logout } from '../store/slices/loginSlice';
import { clearServerModels, setAvailableModels } from '../store/slices/modelSlice';
import { authService } from './auth';

const user = { id: 'test-user', deptId: '216', phone: '' };
const modelResponse = {
  success: true,
  models: [{ modelId: 'test-model', modelName: 'Test model', provider: ProviderName.LobsteraiServer }],
};
const getModels = vi.fn();

beforeEach(() => {
  getModels.mockReset();
  store.dispatch(setLoggedOut());
  store.dispatch(logout());
  store.dispatch(clearServerModels());
  store.dispatch(setAvailableModels([]));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('window', { electron: { auth: { getModels } } });
});

afterEach(() => {
  authService.destroy();
  store.dispatch(logout());
  store.dispatch(clearServerModels());
  store.dispatch(setAvailableModels([]));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test.each([false, true])('recovers enterprise-only models while portal loading is %s', async portalLoading => {
  store.dispatch(setAuthLoading(portalLoading));
  store.dispatch(loginSuccess(user));
  getModels.mockResolvedValue(modelResponse);

  await expect(authService.ensureServerModelsLoaded()).resolves.toBe(true);

  expect(getModels).toHaveBeenCalledExactlyOnceWith({ force: false });
  expect(store.getState().auth.isLoggedIn).toBe(false);
  // 手选专用（自部署）模型随服务端清单一起进 redux（2026-11-16），断言改述「包含」。
  expect(store.getState().model.availableModels).toEqual([
    expect.objectContaining({ id: 'test-model', isServerModel: true }),
    expect.objectContaining({ id: 'xjyh-ds-flash', isServerModel: true }),
  ]);
  expect(store.getState().model.defaultSelectedModel.id).toBe('test-model');
});

test('does not request authenticated models before either login flow completes', async () => {
  await expect(authService.ensureServerModelsLoaded()).resolves.toBe(false);
  expect(getModels).not.toHaveBeenCalled();
});

test('coalesces concurrent recovery and reuses models already loaded', async () => {
  store.dispatch(loginSuccess(user));
  let resolveModels!: (response: typeof modelResponse) => void;
  getModels.mockReturnValue(new Promise(resolve => { resolveModels = resolve; }));

  const first = authService.ensureServerModelsLoaded();
  const second = authService.ensureServerModelsLoaded();
  expect(getModels).toHaveBeenCalledTimes(1);
  resolveModels(modelResponse);

  await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  await expect(authService.ensureServerModelsLoaded()).resolves.toBe(true);
  expect(getModels).toHaveBeenCalledTimes(1);
});

test('allows retry after an empty response', async () => {
  store.dispatch(loginSuccess(user));
  getModels.mockResolvedValueOnce({ success: true, models: [] }).mockResolvedValueOnce(modelResponse);

  await expect(authService.ensureServerModelsLoaded()).resolves.toBe(false);
  await expect(authService.ensureServerModelsLoaded()).resolves.toBe(true);
  expect(getModels).toHaveBeenCalledTimes(2);
});

test.each([false, true])('rejects late models after login cancellation with account switch=%s', async switchAccount => {
  store.dispatch(loginSuccess(user));
  let resolveModels!: (response: typeof modelResponse) => void;
  getModels.mockReturnValue(new Promise(resolve => { resolveModels = resolve; }));
  const pending = authService.ensureServerModelsLoaded();

  authService.cancelEnterpriseLogin();
  store.dispatch(logout());
  if (switchAccount) store.dispatch(loginSuccess({ ...user, id: 'next-user', deptId: '217' }));
  resolveModels(modelResponse);

  await expect(pending).resolves.toBe(false);
  expect(store.getState().model.availableModels).toEqual([]);
});
