import { beforeEach, describe, expect, test, vi } from 'vitest';

import { OpenClawEnginePhase } from '../../shared/openclawEngine/constants';
import {
  __resetOpenClawConfigDeliveryStateForTests,
  deliverOpenClawConfigToGateway,
  flushPendingOpenClawConfigDelivery,
  OpenClawConfigDeliveryMode,
  type OpenClawConfigRpcClient,
  stripPluginIndexManagedKeysFromRawConfig,
} from './openclawConfigDelivery';

const FILE_CONTENT = '{"models":{"providers":{"p":{"models":[{"id":"m-b"}]}}},"meta":{"lastTouchedVersion":"2026.8.1"}}\n';

type RpcCall = { method: string; params: unknown };

function createClient(handlers: {
  hash?: () => unknown;
  set?: (params: unknown, callIndex: number) => unknown;
}): { client: OpenClawConfigRpcClient; calls: RpcCall[] } {
  const calls: RpcCall[] = [];
  let setCalls = 0;
  const client: OpenClawConfigRpcClient = {
    request: async <T,>(method: string, params?: unknown): Promise<T> => {
      calls.push({ method, params });
      if (method === 'config.get') {
        return { hash: handlers.hash ? handlers.hash() : 'hash-1' } as T;
      }
      if (method === 'config.set') {
        setCalls += 1;
        return (handlers.set ? handlers.set(params, setCalls) : { ok: true }) as T;
      }
      throw new Error(`unexpected method ${method}`);
    },
  };
  return { client, calls };
}

function baseInput(overrides: Partial<Parameters<typeof deliverOpenClawConfigToGateway>[0]> = {}) {
  return {
    reason: 'server-models-updated',
    gatewayPhase: OpenClawEnginePhase.Running,
    readConfigFile: () => FILE_CONTENT,
    ensureRpcClient: async () => null as OpenClawConfigRpcClient | null,
    scheduleDeferredRestart: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  __resetOpenClawConfigDeliveryStateForTests();
});

describe('deliverOpenClawConfigToGateway', () => {
  test('running gateway with healthy rpc acks via config.set and schedules no restart', async () => {
    const { client, calls } = createClient({});
    const scheduleDeferredRestart = vi.fn();
    const result = await deliverOpenClawConfigToGateway(baseInput({
      ensureRpcClient: async () => client,
      scheduleDeferredRestart,
    }));

    expect(result.mode).toBe(OpenClawConfigDeliveryMode.Rpc);
    expect(result.restartScheduled).toBe(false);
    expect(scheduleDeferredRestart).not.toHaveBeenCalled();
    expect(calls.map((call) => call.method)).toEqual(['config.get', 'config.set']);
    const setParams = calls[1].params as { raw: string; baseHash?: string };
    expect(setParams.raw).toBe(FILE_CONTENT);
    expect(setParams.baseHash).toBe('hash-1');
  });

  test('base hash conflict retries once with a fresh hash and succeeds', async () => {
    let hashCalls = 0;
    const { client, calls } = createClient({
      hash: () => {
        hashCalls += 1;
        return `hash-${hashCalls}`;
      },
      set: (_params, callIndex) => {
        if (callIndex === 1) {
          throw new Error('INVALID_REQUEST: config changed since last load; re-run config.get and retry');
        }
        return { ok: true };
      },
    });
    const scheduleDeferredRestart = vi.fn();
    const result = await deliverOpenClawConfigToGateway(baseInput({
      ensureRpcClient: async () => client,
      scheduleDeferredRestart,
    }));

    expect(result.mode).toBe(OpenClawConfigDeliveryMode.Rpc);
    expect(calls.map((call) => call.method)).toEqual([
      'config.get',
      'config.set',
      'config.get',
      'config.set',
    ]);
    const retryParams = calls[3].params as { baseHash?: string };
    expect(retryParams.baseHash).toBe('hash-2');
    expect(scheduleDeferredRestart).not.toHaveBeenCalled();
  });

  test('non-hash rpc failure falls back to the deferred restart', async () => {
    const { client } = createClient({
      set: () => {
        throw new Error('socket closed');
      },
    });
    const scheduleDeferredRestart = vi.fn();
    const result = await deliverOpenClawConfigToGateway(baseInput({
      ensureRpcClient: async () => client,
      scheduleDeferredRestart,
    }));

    expect(result.mode).toBe(OpenClawConfigDeliveryMode.Fallback);
    expect(result.restartScheduled).toBe(true);
    expect(scheduleDeferredRestart).toHaveBeenCalledWith(
      'config-delivery-fallback:server-models-updated',
    );
  });

  // 2026-11-24 治本第一层（诊断包 b8eab9f1 / accb3f5c，TWT 测试机）：网关在
  // openclaw.json 锁竞争下等锁 32~120s，客户端 15s 超时先到。超时/锁竞争是
  // 暂态：走有界延迟重投，不再立刻布防会杀在飞轮的 deferred restart。
  test('config.set timeout schedules a delayed redelivery instead of arming a restart', async () => {
    vi.useFakeTimers();
    try {
      let setThrows = true;
      const { client, calls } = createClient({
        set: () => {
          if (setThrows) {
            throw new Error('gateway request timeout for config.set');
          }
          return { ok: true };
        },
      });
      const scheduleDeferredRestart = vi.fn();
      const input = baseInput({
        ensureRpcClient: async () => client,
        scheduleDeferredRestart,
      });

      // 超时先读回确认（3 探针 × 0/1s/2s 延迟 = 假时钟 3s）再判暂态。
      const deliveryPromise = deliverOpenClawConfigToGateway(input);
      await vi.advanceTimersByTimeAsync(3_100);
      const first = await deliveryPromise;

      expect(first.mode).toBe(OpenClawConfigDeliveryMode.Fallback);
      expect(first.restartScheduled).toBe(false);
      expect(first.detail).toContain('transient');
      expect(scheduleDeferredRestart).not.toHaveBeenCalled();

      // 锁让出后重投送达 → 收敛，全程没有布防重启。
      setThrows = false;
      await vi.advanceTimersByTimeAsync(30_000 + 10);
      expect(calls.filter((call) => call.method === 'config.set')).toHaveLength(2);
      expect(scheduleDeferredRestart).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test('definitive file lock timeout goes transient without confirm probes', async () => {
    const { client, calls } = createClient({
      set: () => {
        throw new Error('UNAVAILABLE: Error: file lock timeout for C:\\state\\openclaw.json: code=file_lock_timeout');
      },
    });
    const scheduleDeferredRestart = vi.fn();
    const result = await deliverOpenClawConfigToGateway(baseInput({
      ensureRpcClient: async () => client,
      scheduleDeferredRestart,
    }));

    expect(result.mode).toBe(OpenClawConfigDeliveryMode.Fallback);
    expect(result.restartScheduled).toBe(false);
    expect(result.detail).toContain('transient');
    expect(scheduleDeferredRestart).not.toHaveBeenCalled();
    // 网关明确拒绝（必然未应用）→ 不做读回确认：只有取 hash 的 config.get。
    expect(calls.map((call) => call.method)).toEqual(['config.get', 'config.set']);
  });

  test('transient redelivery exhausts into a real fallback restart after the retry cap', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { client } = createClient({
        set: () => {
          throw new Error('gateway request timeout for config.set');
        },
      });
      const scheduleDeferredRestart = vi.fn();
      const input = baseInput({
        ensureRpcClient: async () => client,
        scheduleDeferredRestart,
      });

      // 首次失败：排重投（attempt 1），不布防。
      const firstPromise = deliverOpenClawConfigToGateway(input);
      await vi.advanceTimersByTimeAsync(3_100);
      const first = await firstPromise;
      expect(first.restartScheduled).toBe(false);

      // 反复让重投 fire（每轮 = 30s 延迟 + 3s 确认探测）；预算耗尽后下一次
      // 暂态失败按原语义降级 fallback，布防 deferred restart。
      for (let guard = 0; guard < 40 && scheduleDeferredRestart.mock.calls.length === 0; guard++) {
        await vi.advanceTimersByTimeAsync(33_000);
      }
      expect(scheduleDeferredRestart).toHaveBeenCalledTimes(1);
      expect(scheduleDeferredRestart).toHaveBeenCalledWith('config-delivery-fallback:server-models-updated');
    } finally {
      warnSpy.mockRestore();
      logSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('second fallback within the rate-limit window does not schedule another restart', async () => {
    const scheduleDeferredRestart = vi.fn();
    let fakeNow = 1_000_000;
    const input = baseInput({
      ensureRpcClient: async () => null,
      scheduleDeferredRestart,
      nowMs: () => fakeNow,
    });

    const first = await deliverOpenClawConfigToGateway(input);
    fakeNow += 60_000;
    const second = await deliverOpenClawConfigToGateway(input);
    fakeNow += 11 * 60_000;
    const third = await deliverOpenClawConfigToGateway(input);

    expect(first.mode).toBe(OpenClawConfigDeliveryMode.Fallback);
    expect(first.restartScheduled).toBe(true);
    expect(second.restartScheduled).toBe(false);
    expect(second.detail).toContain('rate-limited');
    expect(third.restartScheduled).toBe(true);
    expect(scheduleDeferredRestart).toHaveBeenCalledTimes(2);
  });

  // 2026-11-10 投递吞单事故：twin 发布的 config.set 在网关恢复期超时，fallback
  // 撞上 10 分钟限速直接丢弃，盘上配置永远到不了网关（chat.send 报 Agent no
  // longer exists in configuration）。限速必须变成延迟重投，而不是等一次不会
  // 再来的下一次 sync。
  test('rate-limited fallback schedules a delayed redelivery instead of dropping the change', async () => {
    vi.useFakeTimers();
    try {
      let rpcWorks = false;
      const { client, calls } = createClient({});
      const scheduleDeferredRestart = vi.fn();
      const input = baseInput({
        ensureRpcClient: async () => (rpcWorks ? client : null),
        scheduleDeferredRestart,
      });

      // 第一次：RPC 不可用 → 真 fallback（消耗限速配额）。
      const first = await deliverOpenClawConfigToGateway(input);
      expect(first.mode).toBe(OpenClawConfigDeliveryMode.Fallback);
      expect(first.restartScheduled).toBe(true);
      expect(scheduleDeferredRestart).toHaveBeenCalledTimes(1);

      // 60s 后：仍在限速窗内 → 不重启，也不吞单（此时 RPC 仍不可用）。
      vi.advanceTimersByTime(60_000);
      const second = await deliverOpenClawConfigToGateway(input);
      expect(second.mode).toBe(OpenClawConfigDeliveryMode.Fallback);
      expect(second.restartScheduled).toBe(false);
      expect(second.detail).toContain('rate-limited');
      expect(scheduleDeferredRestart).toHaveBeenCalledTimes(1);
      expect(calls).toEqual([]);

      // 网关在重投窗口内恢复（RPC 可用）。
      rpcWorks = true;
      // 推进到重投 fire（限速窗剩余 + 2s 缓冲）→ config.set 成功送达网关。
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 60_000 + 2_000 + 10);
      expect(calls.map((call) => call.method)).toEqual(['config.get', 'config.set']);

      // 重投成功即收敛；此后（窗口已过）新的失败可正常走真 fallback。
      rpcWorks = false;
      const third = await deliverOpenClawConfigToGateway(input);
      expect(third.restartScheduled).toBe(true);
      expect(scheduleDeferredRestart).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test('redelivery gives up after the retry cap instead of looping forever', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const scheduleDeferredRestart = vi.fn();
      const input = baseInput({
        ensureRpcClient: async () => null,
        scheduleDeferredRestart,
      });
      // t0：真 fallback 消耗配额；t0+60s：限速，attempts=1，重投 fire 于 t0+602s。
      await deliverOpenClawConfigToGateway(input);
      vi.advanceTimersByTime(60_000);
      await deliverOpenClawConfigToGateway(input);
      expect(scheduleDeferredRestart).toHaveBeenCalledTimes(1);

      // 每轮在重投 fire 前一刻（距上次真 fallback ≥10min）做一次外部真 fallback
      // 刷新配额，让 fire 时仍被限速（attempts 递增）。6 轮后达到上限，放弃并
      // 留 error 日志。
      vi.advanceTimersByTime(541_000); // → t0+601（fire 前一刻）
      for (let round = 0; round < 6; round++) {
        await deliverOpenClawConfigToGateway(input); // 外部刷新配额
        await vi.advanceTimersByTimeAsync(2_000); // fire：又限速，attempts 递增
        if (round < 5) {
          vi.advanceTimersByTime(599_000); // → 下一轮 fire 前一刻
        }
      }

      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('rate-limited redelivery abandoned'),
      );
      expect(scheduleDeferredRestart).toHaveBeenCalledTimes(7);
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
      logSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('starting gateway skips rpc delivery and defers to boot completion', async () => {
    const { client, calls } = createClient({});
    const ensureRpcClient = vi.fn(async () => client);
    const result = await deliverOpenClawConfigToGateway(baseInput({
      gatewayPhase: OpenClawEnginePhase.Starting,
      ensureRpcClient,
    }));

    expect(ensureRpcClient).not.toHaveBeenCalled();
    expect(result.mode).toBe(OpenClawConfigDeliveryMode.Skipped);
    expect(calls).toEqual([]);
  });

  test('stopped gateway skips delivery without touching the rpc client', async () => {
    const ensureRpcClient = vi.fn(async () => null);
    const scheduleDeferredRestart = vi.fn();
    const result = await deliverOpenClawConfigToGateway(baseInput({
      gatewayPhase: OpenClawEnginePhase.Ready,
      ensureRpcClient,
      scheduleDeferredRestart,
    }));

    expect(result.mode).toBe(OpenClawConfigDeliveryMode.Skipped);
    expect(ensureRpcClient).not.toHaveBeenCalled();
    expect(scheduleDeferredRestart).not.toHaveBeenCalled();
  });

  test('replays the latest startup collaboration config once after gateway readiness', async () => {
    const { client, calls } = createClient({});
    const ensureRpcClient = vi.fn(async () => client);
    const configPath = '/state/openclaw.json';
    const scheduleDeferredRestart = vi.fn();
    let raw = JSON.stringify({ agents: { entries: { meeting: { subagents: { allowAgents: ['meeting'] } } } } });
    const input = baseInput({
      gatewayPhase: OpenClawEnginePhase.Starting,
      configPath,
      readConfigFile: () => raw,
      ensureRpcClient,
      scheduleDeferredRestart,
    });
    await deliverOpenClawConfigToGateway(input);
    await deliverOpenClawConfigToGateway({ ...input, reason: 'agent-profile-published' });
    raw = JSON.stringify({ agents: { entries: { meeting: { subagents: { allowAgents: ['meeting', 'equipment', 'exhibition'] } } } } });
    expect(ensureRpcClient).not.toHaveBeenCalled();

    const result = await flushPendingOpenClawConfigDelivery(configPath, OpenClawEnginePhase.Running);

    expect(result?.mode).toBe(OpenClawConfigDeliveryMode.Rpc);
    expect(calls.map(call => call.method)).toEqual(['config.get', 'config.set']);
    expect(calls[1].params).toEqual({ raw, baseHash: 'hash-1' });
    expect(scheduleDeferredRestart).not.toHaveBeenCalled();
    expect(await flushPendingOpenClawConfigDelivery(configPath, OpenClawEnginePhase.Running)).toBeNull();
    expect(ensureRpcClient).toHaveBeenCalledTimes(1);
  });

  test('retains pending delivery until running without starting an unavailable gateway', async () => {
    const { client, calls } = createClient({});
    await deliverOpenClawConfigToGateway(baseInput({
      gatewayPhase: OpenClawEnginePhase.Starting,
      ensureRpcClient: async () => client,
    }));

    expect(await flushPendingOpenClawConfigDelivery(undefined, OpenClawEnginePhase.Starting)).toBeNull();
    expect(await flushPendingOpenClawConfigDelivery(undefined, OpenClawEnginePhase.Ready)).toBeNull();
    expect(calls).toEqual([]);
    expect((await flushPendingOpenClawConfigDelivery(undefined, OpenClawEnginePhase.Running))?.mode)
      .toBe(OpenClawConfigDeliveryMode.Rpc);
  });

  test('does not replay stopped-gateway writes or another state directory', async () => {
    const ensureRpcClient = vi.fn(async () => null);
    await deliverOpenClawConfigToGateway(baseInput({
      gatewayPhase: OpenClawEnginePhase.Ready,
      configPath: '/stopped/openclaw.json',
      ensureRpcClient,
    }));
    await deliverOpenClawConfigToGateway(baseInput({
      gatewayPhase: OpenClawEnginePhase.Starting,
      configPath: '/starting/openclaw.json',
      ensureRpcClient,
    }));

    expect(await flushPendingOpenClawConfigDelivery('/stopped/openclaw.json', OpenClawEnginePhase.Running)).toBeNull();
    expect(await flushPendingOpenClawConfigDelivery('/other/openclaw.json', OpenClawEnginePhase.Running)).toBeNull();
    expect(ensureRpcClient).not.toHaveBeenCalled();
  });

  test('a normal running delivery supersedes the pending startup delivery', async () => {
    const { client, calls } = createClient({});
    const input = baseInput({ ensureRpcClient: async () => client });
    await deliverOpenClawConfigToGateway({ ...input, gatewayPhase: OpenClawEnginePhase.Starting });
    await deliverOpenClawConfigToGateway(input);

    expect(await flushPendingOpenClawConfigDelivery(undefined, OpenClawEnginePhase.Running)).toBeNull();
    expect(calls.filter(call => call.method === 'config.set')).toHaveLength(1);
  });

  test('duplicate readiness callbacks do not replay concurrently', async () => {
    const { client, calls } = createClient({});
    await deliverOpenClawConfigToGateway(baseInput({
      gatewayPhase: OpenClawEnginePhase.Starting,
      ensureRpcClient: async () => client,
    }));

    const results = await Promise.all([
      flushPendingOpenClawConfigDelivery(undefined, OpenClawEnginePhase.Running),
      flushPendingOpenClawConfigDelivery(undefined, OpenClawEnginePhase.Running),
    ]);

    expect(results[0]?.mode).toBe(OpenClawConfigDeliveryMode.Rpc);
    expect(results[1]).toBeNull();
    expect(calls.filter(call => call.method === 'config.set')).toHaveLength(1);
  });

  test('a new startup write during replay remains queued for the next readiness event', async () => {
    const { client, calls } = createClient({});
    const input = baseInput({
      gatewayPhase: OpenClawEnginePhase.Starting,
      ensureRpcClient: async () => client,
    });
    await deliverOpenClawConfigToGateway(input);
    const replay = flushPendingOpenClawConfigDelivery(undefined, OpenClawEnginePhase.Running);
    await deliverOpenClawConfigToGateway(input);
    await replay;

    expect((await flushPendingOpenClawConfigDelivery(undefined, OpenClawEnginePhase.Running))?.mode)
      .toBe(OpenClawConfigDeliveryMode.Rpc);
    expect(calls.filter(call => call.method === 'config.set')).toHaveLength(2);
  });

  test('startup replay retains the existing deferred-restart fallback on RPC failure', async () => {
    const scheduleDeferredRestart = vi.fn();
    await deliverOpenClawConfigToGateway(baseInput({
      gatewayPhase: OpenClawEnginePhase.Starting,
      scheduleDeferredRestart,
    }));

    const result = await flushPendingOpenClawConfigDelivery(undefined, OpenClawEnginePhase.Running);

    expect(result?.mode).toBe(OpenClawConfigDeliveryMode.Fallback);
    expect(result?.restartScheduled).toBe(true);
    expect(scheduleDeferredRestart).toHaveBeenCalledTimes(1);
  });

  test('unavailable gateway client falls back with a scheduled restart after retrying', async () => {
    const scheduleDeferredRestart = vi.fn();
    const ensureRpcClient = vi.fn(async () => null as OpenClawConfigRpcClient | null);
    const result = await deliverOpenClawConfigToGateway(baseInput({
      ensureRpcClient,
      scheduleDeferredRestart,
    }));

    expect(ensureRpcClient).toHaveBeenCalledTimes(2);
    expect(result.mode).toBe(OpenClawConfigDeliveryMode.Fallback);
    expect(result.restartScheduled).toBe(true);
  });

  // A gateway stalling its event loop blows the handshake window and then
  // connects moments later; the retry must catch that instead of restarting it.
  test('client that only connects on the retry delivers without scheduling a restart', async () => {
    const { client, calls } = createClient({});
    const scheduleDeferredRestart = vi.fn();
    let attempts = 0;
    const ensureRpcClient = vi.fn(async (): Promise<OpenClawConfigRpcClient | null> => {
      attempts += 1;
      return attempts === 1 ? null : client;
    });

    const result = await deliverOpenClawConfigToGateway(baseInput({
      ensureRpcClient,
      scheduleDeferredRestart,
    }));

    expect(ensureRpcClient).toHaveBeenCalledTimes(2);
    expect(result.mode).toBe(OpenClawConfigDeliveryMode.Rpc);
    expect(scheduleDeferredRestart).not.toHaveBeenCalled();
    expect(calls.map((call) => call.method)).toEqual(['config.get', 'config.set']);
  });

  test('client rejection on the first attempt is retried before degrading', async () => {
    const { client } = createClient({});
    const scheduleDeferredRestart = vi.fn();
    let attempts = 0;
    const ensureRpcClient = vi.fn(async (): Promise<OpenClawConfigRpcClient | null> => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('OpenClaw gateway client connect timeout after 60000ms.');
      }
      return client;
    });

    const result = await deliverOpenClawConfigToGateway(baseInput({
      ensureRpcClient,
      scheduleDeferredRestart,
    }));

    expect(result.mode).toBe(OpenClawConfigDeliveryMode.Rpc);
    expect(scheduleDeferredRestart).not.toHaveBeenCalled();
  });

  test('config file read failure and empty content degrade to fallback', async () => {
    const readFailure = await deliverOpenClawConfigToGateway(baseInput({
      readConfigFile: () => {
        throw new Error('ENOENT');
      },
    }));
    expect(readFailure.mode).toBe(OpenClawConfigDeliveryMode.Fallback);
    expect(readFailure.detail).toContain('config file read failed');

    __resetOpenClawConfigDeliveryStateForTests();
    const emptyFile = await deliverOpenClawConfigToGateway(baseInput({
      readConfigFile: () => '   ',
    }));
    expect(emptyFile.mode).toBe(OpenClawConfigDeliveryMode.Fallback);
    expect(emptyFile.detail).toContain('config file is empty');
  });

  test('config.set payload is the exact file content, never config.get output', async () => {
    const { client, calls } = createClient({
      hash: () => 'hash-x',
    });
    await deliverOpenClawConfigToGateway(baseInput({
      ensureRpcClient: async () => client,
    }));

    const setParams = calls.find((call) => call.method === 'config.set')?.params as { raw: string };
    expect(setParams.raw).toBe(FILE_CONTENT);
    expect(setParams.raw).not.toContain('__OPENCLAW_REDACTED__');
  });

  test('plugins.installs is stripped from the config.set payload, other keys survive', async () => {
    const fileWithInstalls = JSON.stringify({
      plugins: {
        entries: { xai: { enabled: true } },
        allow: ['xai'],
        installs: { xai: { version: '1.0.0' } },
      },
      meta: { lastTouchedVersion: '2026.8.1' },
    });
    const { client, calls } = createClient({});
    const result = await deliverOpenClawConfigToGateway(baseInput({
      readConfigFile: () => fileWithInstalls,
      ensureRpcClient: async () => client,
    }));

    expect(result.mode).toBe(OpenClawConfigDeliveryMode.Rpc);
    const setParams = calls.find((call) => call.method === 'config.set')?.params as { raw: string };
    const sent = JSON.parse(setParams.raw) as {
      plugins: Record<string, unknown>;
      meta: Record<string, unknown>;
    };
    expect(sent.plugins.installs).toBeUndefined();
    expect(sent.plugins.entries).toEqual({ xai: { enabled: true } });
    expect(sent.plugins.allow).toEqual(['xai']);
    expect(sent.meta).toEqual({ lastTouchedVersion: '2026.8.1' });
  });

  test('invalid-config rejection reports rejected mode and never schedules a restart', async () => {
    const { client } = createClient({
      set: () => {
        throw new Error('invalid config: plugins: Unrecognized key: "installs"');
      },
    });
    const scheduleDeferredRestart = vi.fn();
    const result = await deliverOpenClawConfigToGateway(baseInput({
      ensureRpcClient: async () => client,
      scheduleDeferredRestart,
    }));

    expect(result.mode).toBe(OpenClawConfigDeliveryMode.Rejected);
    expect(result.restartScheduled).toBe(false);
    expect(result.detail).toContain('restart skipped');
    expect(scheduleDeferredRestart).not.toHaveBeenCalled();
  });

  test('rejection does not consume the fallback restart rate-limit window', async () => {
    const rejecting = createClient({
      set: () => {
        throw new Error('invalid config: plugins: Unrecognized key: "installs"');
      },
    });
    const scheduleDeferredRestart = vi.fn();
    const rejected = await deliverOpenClawConfigToGateway(baseInput({
      ensureRpcClient: async () => rejecting.client,
      scheduleDeferredRestart,
    }));
    const disconnected = createClient({
      set: () => {
        throw new Error('socket closed');
      },
    });
    const fellBack = await deliverOpenClawConfigToGateway(baseInput({
      ensureRpcClient: async () => disconnected.client,
      scheduleDeferredRestart,
    }));

    expect(rejected.mode).toBe(OpenClawConfigDeliveryMode.Rejected);
    expect(fellBack.mode).toBe(OpenClawConfigDeliveryMode.Fallback);
    expect(fellBack.restartScheduled).toBe(true);
    expect(scheduleDeferredRestart).toHaveBeenCalledTimes(1);
  });

  test.each([false, true])('rejects QA ownership validation failures without restarting (hash retry=%s)', async (retry) => {
    const cause = 'UNAVAILABLE: Config validation failed: agents.ownership: '
      + 'agents.ownership=explicit cannot be combined with a legacy default=true marker: '
      + 'code=CONFIG_VALIDATION_FAILED';
    const { client, calls } = createClient({
      set: (_params, callIndex) => {
        if (retry && callIndex === 1) {
          throw new Error('INVALID_REQUEST: config changed since last load');
        }
        throw new Error(cause);
      },
    });
    const scheduleDeferredRestart = vi.fn();
    const result = await deliverOpenClawConfigToGateway(baseInput({
      ensureRpcClient: async () => client,
      scheduleDeferredRestart,
    }));

    expect(result.mode).toBe(OpenClawConfigDeliveryMode.Rejected);
    expect(result.restartScheduled).toBe(false);
    expect(result.detail).toContain('agents.ownership');
    expect(scheduleDeferredRestart).not.toHaveBeenCalled();
    expect(calls.filter(call => call.method === 'config.set')).toHaveLength(retry ? 2 : 1);
  });
});

describe('stripPluginIndexManagedKeysFromRawConfig', () => {
  test('returns non-JSON and installs-free content unchanged', () => {
    expect(stripPluginIndexManagedKeysFromRawConfig('not json {')).toBe('not json {');
    expect(stripPluginIndexManagedKeysFromRawConfig(FILE_CONTENT)).toBe(FILE_CONTENT);
    const noPlugins = '{"gateway":{"mode":"local"}}\n';
    expect(stripPluginIndexManagedKeysFromRawConfig(noPlugins)).toBe(noPlugins);
  });

  test('drops the plugins object entirely when installs was its only key', () => {
    const raw = JSON.stringify({
      plugins: { installs: { xai: { version: '1.0.0' } } },
      gateway: { mode: 'local' },
    });
    const stripped = JSON.parse(stripPluginIndexManagedKeysFromRawConfig(raw)) as Record<string, unknown>;
    expect(stripped.plugins).toBeUndefined();
    expect(stripped.gateway).toEqual({ mode: 'local' });
  });
});
