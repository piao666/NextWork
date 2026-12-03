import { describe, expect, test, vi } from 'vitest';

import { OpenClawEnginePhase } from '../../shared/openclawEngine/constants';
import {
  enqueueDeferredConfigSync,
  OpenClawConfigSyncDeferral,
  shouldDeferConfigSyncForGatewayStartup,
} from './openclawConfigSyncDeferral';

describe('openclawConfigSyncDeferral', () => {
  describe('shouldDeferConfigSyncForGatewayStartup', () => {
    test('defers only while the gateway is starting', () => {
      expect(shouldDeferConfigSyncForGatewayStartup(OpenClawEnginePhase.Starting)).toBe(true);
    });

    // 2026-12-01 现场的两个边界：`ready` 是还没 fork 的空闲态，`error`/`ready` 是
    // 启动失败后的退回态。这几种下写盘都安全（没有引擎在读它做启动迁移），
    // 而且欠账要在这些阶段补上，所以绝不能被判成「延后」。
    test.each([
      ['ready', OpenClawEnginePhase.Ready],
      ['running', OpenClawEnginePhase.Running],
      ['error', OpenClawEnginePhase.Error],
      ['not_installed', OpenClawEnginePhase.NotInstalled],
      ['installing', OpenClawEnginePhase.Installing],
    ])('does not defer when phase is %s', (_label, phase) => {
      expect(shouldDeferConfigSyncForGatewayStartup(phase)).toBe(false);
    });

    test('does not defer when the phase is unknown', () => {
      expect(shouldDeferConfigSyncForGatewayStartup(undefined)).toBe(false);
    });
  });

  describe('enqueueDeferredConfigSync', () => {
    test('appends entries with different reasons and preserves call order', () => {
      const first = enqueueDeferredConfigSync([], { reason: 'startup', options: { a: 1 }, queuedAt: 10 });
      const second = enqueueDeferredConfigSync(first.queue, { reason: 'auth-tokens-login', options: { b: 2 }, queuedAt: 20 });
      const third = enqueueDeferredConfigSync(second.queue, { reason: 'mcp-config', options: { c: 3 }, queuedAt: 30 });

      expect(second.replaced).toBe(false);
      expect(third.queue.map((item) => item.reason)).toEqual(['startup', 'auth-tokens-login', 'mcp-config']);
      expect(third.queue.map((item) => item.queuedAt)).toEqual([10, 20, 30]);
    });

    // 同 reason 反复触发（IM 轮询的 channel-sync 就是这种）只保留最后一次的参数：
    // 早的早被晚的覆盖，逐条重放只会把同一个 sync 白跑 N 遍。
    test('replaces an existing entry with the same reason', () => {
      const queued = enqueueDeferredConfigSync([], { reason: 'startup', options: { v: 1 }, queuedAt: 10 });
      const replaced = enqueueDeferredConfigSync(queued.queue, { reason: 'startup', options: { v: 2 }, queuedAt: 99 });

      expect(replaced.replaced).toBe(true);
      expect(replaced.queue).toHaveLength(1);
      expect(replaced.queue[0]).toEqual({ reason: 'startup', options: { v: 2 }, queuedAt: 99 });
    });

    // 顺序即覆盖关系：替换必须原地发生，不能挪到队尾，否则「先 startup 后 login」会反过来。
    test('replaces in place instead of moving the entry to the end', () => {
      const queued = enqueueDeferredConfigSync([], { reason: 'startup', options: {}, queuedAt: 10 });
      const withSecond = enqueueDeferredConfigSync(queued.queue, { reason: 'auth-tokens-login', options: {}, queuedAt: 20 });
      const replaced = enqueueDeferredConfigSync(withSecond.queue, { reason: 'startup', options: { newer: true }, queuedAt: 30 });

      expect(replaced.queue.map((item) => item.reason)).toEqual(['startup', 'auth-tokens-login']);
      expect(replaced.queue[0].options).toEqual({ newer: true });
    });

    test('does not mutate the input queue', () => {
      const original = Object.freeze([{ reason: 'startup', options: {}, queuedAt: 1 }]);
      const replaced = enqueueDeferredConfigSync(original, { reason: 'startup', options: { v: 2 }, queuedAt: 2 });

      expect(original[0].queuedAt).toBe(1);
      expect(replaced.queue).not.toBe(original);
    });
  });

  describe('OpenClawConfigSyncDeferral', () => {
    const tick = async (): Promise<void> => {
      // 让微任务 + 其后的 await 链都跑完（flush 内部有 await，要多让几轮）。
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    };

    const setup = () => {
      let blocked = true;
      const sync = vi.fn(async (_options: unknown, _reason: string): Promise<void> => {});
      const onError = vi.fn();
      const deferral = new OpenClawConfigSyncDeferral({
        isBlocked: () => blocked,
        sync,
        onError,
      });
      return {
        sync,
        onError,
        deferral,
        leaveStartup: (): void => {
          blocked = false;
          deferral.notifyEngineStateChanged();
        },
        enterStartup: (): void => {
          blocked = true;
        },
      };
    };

    test('holds the sync while the gateway is starting and never writes early', async () => {
      const { deferral, sync } = setup();

      deferral.defer('startup', { step: 1 });
      await tick();

      expect(sync).not.toHaveBeenCalled();
      expect(deferral.pendingReasons()).toEqual(['startup']);
    });

    test('replays once the gateway leaves the starting phase', async () => {
      const { deferral, sync, leaveStartup } = setup();

      deferral.defer('auth-tokens-login', { token: 'yes' });
      await tick();
      leaveStartup();
      await tick();

      expect(sync).toHaveBeenCalledTimes(1);
      expect(sync).toHaveBeenCalledWith({ token: 'yes' }, 'auth-tokens-login');
      expect(deferral.pendingReasons()).toEqual([]);
    });

    // 「先 startup 后 login」是现场的覆盖关系：login 那次带的是完整配置，必须后写。
    test('replays different reasons in call order', async () => {
      const { deferral, sync, leaveStartup } = setup();

      deferral.defer('startup', { n: 1 });
      deferral.defer('auth-tokens-login', { n: 2 });
      deferral.defer('mcp-config', { n: 3 });
      await tick();
      leaveStartup();
      await tick();

      expect(sync.mock.calls.map((call) => (call[0] as { n: number }).n)).toEqual([1, 2, 3]);
      expect(sync.mock.calls.map((call) => call[1])).toEqual(['startup', 'auth-tokens-login', 'mcp-config']);
    });

    test('collapses repeated syncs with the same reason into the last one', async () => {
      const { deferral, sync, leaveStartup } = setup();

      deferral.defer('channel-sync', { v: 1 });
      deferral.defer('channel-sync', { v: 2 });
      deferral.defer('channel-sync', { v: 3 });
      await tick();
      leaveStartup();
      await tick();

      expect(sync).toHaveBeenCalledTimes(1);
      expect(sync).toHaveBeenCalledWith({ v: 3 }, 'channel-sync');
    });

    // 启动失败会退回 ready/error，再被 supervisor 拉起又进 starting。欠账不能在
    // 这个空档被写下去（那正是下一次启动的脚下），也不能丢。
    test('keeps holding across a startup that fails and restarts', async () => {
      const { deferral, sync, leaveStartup, enterStartup } = setup();

      deferral.defer('startup', {});
      leaveStartup(); // 引擎退出 → ready
      enterStartup(); // supervisor 立刻又拉起 → starting（同一事件循环内）
      deferral.notifyEngineStateChanged();
      await tick();

      expect(sync).not.toHaveBeenCalled();
      expect(deferral.pendingReasons()).toEqual(['startup']);

      leaveStartup();
      await tick();
      expect(sync).toHaveBeenCalledTimes(1);
    });

    test('a failed replay does not block the remaining ones', async () => {
      const onError = vi.fn();
      const sync = vi.fn(async (_options: unknown, reason: string): Promise<void> => {
        if (reason === 'auth-tokens-login') throw new Error('config sync failed');
      });
      const deferral = new OpenClawConfigSyncDeferral({ isBlocked: () => false, sync, onError });

      deferral.defer('startup', {});
      deferral.defer('auth-tokens-login', {});
      deferral.defer('mcp-config', {});
      await tick();

      expect(sync).toHaveBeenCalledTimes(3);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0]).toBeInstanceOf(Error);
      expect(onError.mock.calls[0][1]).toBe('auth-tokens-login');
      expect(deferral.pendingReasons()).toEqual([]);
    });

    // 重做的 sync 会触发引擎重启 ⇒ status 事件 ⇒ notifyEngineStateChanged。
    // 没有重入闸就是「重放 → 状态事件 → 重放」的自激循环。
    test('does not re-enter while a replay is in flight', async () => {
      // ⚠️ 类型写成 `() => void`、别包成 `(): void`：`let x!: (): void` 会让
      // @typescript-eslint/parser 报 `'=>' expected`（与仓库其它测试同款写法）。
      let resolveFirst!: () => void;
      const sync = vi.fn(async (_options: unknown, _reason: string): Promise<void> => {
        await new Promise<void>((resolve) => { resolveFirst = resolve; });
      });
      const deferral = new OpenClawConfigSyncDeferral({ isBlocked: () => false, sync, onError: vi.fn() });

      deferral.defer('startup', {});
      await tick();
      expect(sync).toHaveBeenCalledTimes(1);

      // 重放还没结束，状态事件又来了。
      deferral.notifyEngineStateChanged();
      deferral.notifyEngineStateChanged();
      await tick();
      expect(sync).toHaveBeenCalledTimes(1);

      resolveFirst();
      await tick();
      expect(sync).toHaveBeenCalledTimes(1);
      expect(deferral.pendingReasons()).toEqual([]);
    });

    // 重放途中新欠的账属于下一批，不能被这一批吞掉，也不能让这一批跑两遍。
    test('a sync deferred during a replay runs in the next batch', async () => {
      let release!: () => void;
      const sync = vi.fn(async (_options: unknown, reason: string): Promise<void> => {
        if (reason === 'startup') {
          await new Promise<void>((resolve) => { release = resolve; });
        }
      });
      const deferral = new OpenClawConfigSyncDeferral({ isBlocked: () => false, sync, onError: vi.fn() });

      deferral.defer('startup', {});
      await tick();
      expect(sync).toHaveBeenCalledTimes(1);

      // 重放还没结束，又来了一笔新的欠账。
      deferral.defer('mcp-config', {});
      expect(deferral.pendingReasons()).toEqual(['mcp-config']);

      release();
      await tick();
      expect(sync.mock.calls.map((call) => call[1])).toEqual(['startup', 'mcp-config']);
      expect(deferral.pendingReasons()).toEqual([]);
    });

    test('ignores status events when nothing is pending', async () => {
      const { deferral, sync, leaveStartup } = setup();

      leaveStartup();
      deferral.notifyEngineStateChanged();
      await tick();

      expect(sync).not.toHaveBeenCalled();
    });
  });
});
