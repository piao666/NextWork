import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    isPackaged: false,
  },
}));

import {
  getHardRestartInFlightReason,
  isHardRestartInFlight,
  onHardRestartSettled,
  withHardRestartGate,
} from './openclawConfigSyncGate';
import { ServerModelSyncRecovery } from './serverModelSyncRecovery';

// The gate holds module-level state; reset deterministically between tests by
// running each scenario to completion (finally always releases).
beforeEach(() => {
  expect(isHardRestartInFlight()).toBe(false);
});

afterEach(() => {
  expect(isHardRestartInFlight()).toBe(false);
});

test('刀4: gate is held while the wrapped restart runs and released on success', async () => {
  let observedDuringRun = false;
  const result = await withHardRestartGate('config-sync:test', async () => {
    observedDuringRun = isHardRestartInFlight();
    expect(getHardRestartInFlightReason()).toBe('config-sync:test');
    return 'done';
  });
  expect(result).toBe('done');
  expect(observedDuringRun).toBe(true);
  expect(isHardRestartInFlight()).toBe(false);
});

test('刀4: gate is released even when the wrapped restart throws', async () => {
  await expect(withHardRestartGate('config-sync:boom', async () => {
    expect(isHardRestartInFlight()).toBe(true);
    throw new Error('restart failed');
  })).rejects.toThrow('restart failed');
  expect(isHardRestartInFlight()).toBe(false);
  expect(getHardRestartInFlightReason()).toBeNull();
});

test('刀4: gate is held across awaits inside the wrapped restart', async () => {
  let sawHeldAfterAwait = false;
  await withHardRestartGate('config-sync:slow', async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    sawHeldAfterAwait = isHardRestartInFlight();
    return null;
  });
  expect(sawHeldAfterAwait).toBe(true);
});

test.each([false, true])('notifies queued model recovery after restart settles (failed=%s)', async failed => {
  const sync = vi.fn().mockResolvedValue(undefined);
  const recovery = new ServerModelSyncRecovery({
    getScope: () => 'account',
    isBlocked: isHardRestartInFlight,
    needsSync: () => true,
    sync,
    onError: vi.fn(),
  });
  const unsubscribe = onHardRestartSettled(() => recovery.notifyReady());
  try {
    const restart = withHardRestartGate('model-recovery', async () => {
      recovery.request({ modelIds: ['qwen3.6-flash'], force: false });
      await Promise.resolve();
      recovery.notifyReady();
      expect(sync).not.toHaveBeenCalled();
      if (failed) throw new Error('restart failed');
    });
    if (failed) await expect(restart).rejects.toThrow('restart failed');
    else await restart;
    await vi.waitFor(() => expect(sync).toHaveBeenCalledOnce());
    expect(isHardRestartInFlight()).toBe(false);
  } finally {
    unsubscribe();
    recovery.dispose();
  }
});

test('unsubscribes restart completion listeners', async () => {
  const listener = vi.fn();
  const unsubscribe = onHardRestartSettled(listener);
  unsubscribe();
  await withHardRestartGate('unsubscribed', async () => {});
  expect(listener).not.toHaveBeenCalled();
});
