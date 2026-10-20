import { describe, expect, test, vi } from 'vitest';

import { OpenClawProviderId } from '../../shared/providers/constants';
import {
  hasCompleteServerModelDefaults,
  ServerModelSyncRecovery,
  type ServerModelSyncRequest,
} from './serverModelSyncRecovery';

const modelIds = ['deepseek-v4-flash-0731', 'qwen3.6-flash'];
const modelDefaults = Object.fromEntries(modelIds.map(id => [`${OpenClawProviderId.LobsteraiServer}/${id}`, {}]));
const settle = async () => {
  for (let index = 0; index < 8; index++) await Promise.resolve();
};

describe('server model defaults inspection', () => {
  test.each([[], [{ id: 'main' }], [{ id: 'main' }, { id: 'employee' }]])(
    'accepts unrestricted agents without generating a missing-allowlist signal: %j', list => {
      const config = { agents: { defaults: {}, list } };
      expect(hasCompleteServerModelDefaults(config, modelIds)).toBe(true);
      expect(hasCompleteServerModelDefaults({ agents: { defaults: { models: {} } } }, modelIds)).toBe(true);
    },
  );

  test('inherits complete defaults for custom agents with absent or partial overrides', () => {
    const config = { agents: {
      defaults: { models: modelDefaults },
      list: [{ id: 'employee' }, { id: 'other', models: { [Object.keys(modelDefaults)[0]]: {} } }],
    } };
    expect(hasCompleteServerModelDefaults(config, modelIds)).toBe(true);
  });

  test('detects an incomplete generated model map rather than absent per-agent maps', () => {
    expect(hasCompleteServerModelDefaults({ agents: { defaults: {
      models: { [Object.keys(modelDefaults)[0]]: {} },
    } } }, modelIds)).toBe(false);
  });

  test('rejects malformed defaults and normalizes requested IDs', () => {
    expect(hasCompleteServerModelDefaults({ agents: { defaults: { models: [] as never } } }, modelIds)).toBe(false);
    expect(hasCompleteServerModelDefaults({ agents: { defaults: { models: modelDefaults } } }, [' ', ` ${modelIds[0]} `])).toBe(true);
  });
});

function fixture() {
  const state = { blocked: true, scope: 'account-a' as string | null, missing: true };
  const sync = vi.fn<(request: ServerModelSyncRequest, isCurrent: () => boolean) => Promise<void>>()
    .mockResolvedValue(undefined);
  const onError = vi.fn();
  const recovery = new ServerModelSyncRecovery({
    getScope: () => state.scope,
    isBlocked: () => state.blocked,
    needsSync: request => request.force || state.missing,
    sync,
    onError,
  });
  return { state, sync, onError, recovery };
}

describe('server model sync recovery', () => {
  test('coalesces startup requests and restores config on readiness without another catalog fetch', async () => {
    const { state, sync, recovery } = fixture();
    recovery.request({ modelIds: ['old'], force: false });
    recovery.request({ modelIds, force: false });
    await settle();
    expect(sync).not.toHaveBeenCalled();
    state.blocked = false;
    recovery.notifyReady();
    recovery.notifyReady();
    await settle();
    expect(sync).toHaveBeenCalledOnce();
    expect(sync.mock.calls[0][0].modelIds).toEqual(modelIds);
    recovery.notifyReady();
    await settle();
    expect(sync).toHaveBeenCalledOnce();
  });

  test('does not lose a metadata change when a repeated unchanged request replaces the pending one', async () => {
    const { state, sync, recovery } = fixture();
    state.missing = false;
    recovery.request({ modelIds: ['old'], force: true });
    recovery.request({ modelIds, force: false });
    await settle();
    state.blocked = false;
    recovery.notifyReady();
    await settle();
    expect(sync).toHaveBeenCalledOnce();
    expect(sync.mock.calls[0][0]).toMatchObject({ modelIds, force: true });
  });

  test('rechecks and skips repair when startup already restored the missing config', async () => {
    const { state, sync, recovery } = fixture();
    recovery.request({ modelIds, force: false });
    await settle();
    state.missing = false;
    state.blocked = false;
    recovery.notifyReady();
    await settle();
    expect(sync).not.toHaveBeenCalled();
    state.missing = true;
    recovery.notifyReady();
    await settle();
    expect(sync).not.toHaveBeenCalled();
  });

  test.each([null, 'account-b'])('drops pending requests when account scope changes to %s', async scope => {
    const { state, sync, recovery } = fixture();
    recovery.request({ modelIds, force: true });
    await settle();
    state.scope = scope;
    state.blocked = false;
    recovery.notifyReady();
    await settle();
    expect(sync).not.toHaveBeenCalled();
  });

  test('logout cancels pending work even when the same account logs back in', async () => {
    const { state, sync, recovery } = fixture();
    recovery.request({ modelIds, force: true });
    recovery.cancel();
    state.blocked = false;
    recovery.notifyReady();
    await settle();
    expect(sync).not.toHaveBeenCalled();
    recovery.request({ modelIds, force: false });
    await settle();
    expect(sync).toHaveBeenCalledOnce();
  });

  test('serializes in-flight sync and coalesces follow-up requests to the latest catalog', async () => {
    const { state, sync, recovery } = fixture();
    state.blocked = false;
    let finish!: () => void;
    sync.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    recovery.request({ modelIds: ['first'], force: true });
    await settle();
    recovery.request({ modelIds: ['second'], force: true });
    recovery.request({ modelIds: ['latest'], force: true });
    recovery.notifyReady();
    await settle();
    expect(sync).toHaveBeenCalledOnce();
    finish();
    await settle();
    expect(sync).toHaveBeenCalledTimes(2);
    expect(sync.mock.calls[1][0].modelIds).toEqual(['latest']);
  });

  test('invalidates queued writes after logout or application cleanup', async () => {
    const { state, sync, recovery } = fixture();
    state.blocked = false;
    let finish!: () => void;
    let canApply!: () => boolean;
    sync.mockImplementationOnce((_request, isCurrent) => {
      canApply = isCurrent;
      return new Promise(resolve => { finish = resolve; });
    });
    recovery.request({ modelIds, force: true });
    await settle();
    expect(canApply()).toBe(true);
    recovery.cancel();
    expect(canApply()).toBe(false);
    recovery.request({ modelIds, force: true });
    recovery.dispose();
    finish();
    recovery.notifyReady();
    await settle();
    expect(sync).toHaveBeenCalledOnce();
  });

  test('reports failed sync without a retry loop and permits a later explicit repair', async () => {
    const { state, sync, recovery, onError } = fixture();
    state.blocked = false;
    const error = new Error('sync failed');
    sync.mockRejectedValueOnce(error);
    recovery.request({ modelIds, force: false });
    await settle();
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    recovery.notifyReady();
    await settle();
    expect(sync).toHaveBeenCalledOnce();
    recovery.request({ modelIds, force: false });
    await settle();
    expect(sync).toHaveBeenCalledTimes(2);
  });

  test('unchanged unrestricted config remains idle across repeated catalog loads', async () => {
    const { state, sync, recovery } = fixture();
    state.blocked = false;
    state.missing = false;
    for (let index = 0; index < 3; index++) {
      recovery.request({ modelIds, force: false });
      await settle();
    }
    expect(sync).not.toHaveBeenCalled();
  });
});
