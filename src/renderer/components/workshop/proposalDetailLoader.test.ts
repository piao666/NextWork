/**
 * 读取提案详情的重试节奏与请求合并（2026-12-08 测试机 1.2.3「采纳置灰」）。
 *
 * 每个用例对应一条规则。最要紧的是两组：
 * - 「读失败后接着读」：原来只补读一次，第二次失败就永远灰着；
 * - 「合并请求」：原来同一条提案同时发出 4 个内容相同的请求。
 */
import { describe, expect, test, vi } from 'vitest';

import {
  createInspectLoader,
  createInspectRetryScheduler,
  INSPECT_MAX_RETRIES,
  INSPECT_RETRY_DELAYS_MS,
  nextInspectRetryDelayMs,
} from './proposalDetailLoader';

/**
 * 假时钟：只推进时间、不真等。`fire()` 触发所有已到点的定时器。
 * 调度器的定时器接口是注入的，所以不需要依赖 vitest 的 fake timers。
 */
function makeClock() {
  let now = 0;
  let nextId = 1;
  const pending = new Map<number, { at: number; callback: () => void }>();
  const setTimer = (callback: () => void, delayMs: number): number => {
    const id = nextId;
    nextId += 1;
    pending.set(id, { at: now + delayMs, callback });
    return id;
  };
  const clearTimer = (handle: unknown): void => {
    pending.delete(handle as number);
  };
  const advance = (ms: number): void => {
    now += ms;
    for (const [id, timer] of [...pending.entries()]) {
      if (timer.at <= now) {
        pending.delete(id);
        timer.callback();
      }
    }
  };
  return { setTimer, clearTimer, advance, pending };
}

describe('nextInspectRetryDelayMs', () => {
  test('第一次失败后隔 8 秒重试（沿用原值，覆盖引擎启动收尾）', () => {
    expect(nextInspectRetryDelayMs(1)).toBe(8_000);
  });

  test('之后逐次加长，30 秒封顶（不在引擎忙时叠请求，也不让按钮恢复太慢）', () => {
    const delays: number[] = [];
    for (let failures = 2; failures <= INSPECT_MAX_RETRIES; failures += 1) {
      const delay = nextInspectRetryDelayMs(failures);
      // 上限之内的每一档都必须有间隔值。
      expect(delay).not.toBeNull();
      if (delay !== null) delays.push(delay);
    }
    expect(delays).toHaveLength(INSPECT_MAX_RETRIES - 1);
    for (let index = 1; index < delays.length; index += 1) {
      expect(delays[index]).toBeGreaterThanOrEqual(delays[index - 1]);
    }
    expect(Math.max(...delays)).toBe(30_000);
  });

  test('现场：连续失败两次后仍会继续重试（原来第二次失败就停了）', () => {
    expect(nextInspectRetryDelayMs(2)).not.toBeNull();
    expect(nextInspectRetryDelayMs(3)).not.toBeNull();
  });

  test('达到上限后停止，不会无限重试（提案真的读不到时）', () => {
    // 最后一次允许的重试仍有间隔值。
    expect(nextInspectRetryDelayMs(INSPECT_MAX_RETRIES)).toBe(30_000);
    // 从上限之后起，每一档都必须是 null —— 逐个检查，免得只挡住了一档。
    for (let failures = INSPECT_MAX_RETRIES + 1; failures <= INSPECT_MAX_RETRIES + 20; failures += 1) {
      expect(nextInspectRetryDelayMs(failures)).toBeNull();
    }
  });

  test('非法入参不重试', () => {
    expect(nextInspectRetryDelayMs(0)).toBeNull();
    expect(nextInspectRetryDelayMs(-1)).toBeNull();
    expect(nextInspectRetryDelayMs(1.5)).toBeNull();
  });
});

describe('createInspectLoader', () => {
  test('同一条提案在途时再次读取：复用在途请求，不重复发给引擎', async () => {
    let finish!: (value: string) => void;
    const inspect = vi.fn(
      () => new Promise<string>((resolve) => { finish = resolve; }),
    );
    const load = createInspectLoader(inspect);

    const first = load('p-1');
    const second = load('p-1');
    const third = load('p-1');
    finish('detail');
    const results = await Promise.all([first, second, third]);

    expect(inspect).toHaveBeenCalledTimes(1);
    expect(results).toEqual(['detail', 'detail', 'detail']);
  });

  test('不同提案互不影响，各发各的', async () => {
    const inspect = vi.fn(async (id: string) => id);
    const load = createInspectLoader(inspect);

    await Promise.all([load('p-1'), load('p-2'), load('p-1')]);

    expect(inspect).toHaveBeenCalledTimes(2);
    expect(inspect.mock.calls.map(([id]) => id).sort()).toEqual(['p-1', 'p-2']);
  });

  test('请求结束后再次读取会重新发起（读成功后强制刷新要用）', async () => {
    let calls = 0;
    const inspect = vi.fn(async () => { calls += 1; return `result-${calls}`; });
    const load = createInspectLoader(inspect);

    expect(await load('p-1')).toBe('result-1');
    expect(await load('p-1')).toBe('result-2');
    expect(inspect).toHaveBeenCalledTimes(2);
  });

  test('请求失败不会被「粘住」：失败后再读会重新发起', async () => {
    const inspect = vi.fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce('detail');
    const load = createInspectLoader(inspect);

    await expect(load('p-1')).rejects.toThrow('timeout');
    await expect(load('p-1')).resolves.toBe('detail');
    expect(inspect).toHaveBeenCalledTimes(2);
  });

  test('等待在途请求的一方拿到的是同一个结果，即使它是在请求快结束时才来', async () => {
    let finish!: (value: string) => void;
    const inspect = vi.fn(
      () => new Promise<string>((resolve) => { finish = resolve; }),
    );
    const load = createInspectLoader(inspect);

    const first = load('p-1');
    const late = load('p-1');
    finish('detail');

    expect(await first).toBe('detail');
    expect(await late).toBe('detail');
    expect(inspect).toHaveBeenCalledTimes(1);
  });
});

describe('createInspectRetryScheduler', () => {
  test('现场：第一次读超时后不会只补一次 —— 连续失败会按间隔一直重试，直到读到为止', () => {
    const clock = makeClock();
    const retry = vi.fn();
    const scheduler = createInspectRetryScheduler(retry, clock.setTimer, clock.clearTimer);

    // 挂载读失败。
    scheduler.recordFailure('p-1');
    expect(scheduler.getFailures('p-1')).toBe(1);
    expect(retry).toHaveBeenCalledTimes(0);

    // 原规则：8 秒后补读一次，再失败就停。新规则：第二次失败后仍然继续。
    clock.advance(8_000);
    expect(retry).toHaveBeenCalledTimes(1);
    scheduler.recordFailure('p-1'); // 补读又失败（测试机上就是这样）
    expect(clock.pending.size).toBe(1); // 仍排着下一次重试
    clock.advance(15_000);
    expect(retry).toHaveBeenCalledTimes(2);
    scheduler.recordFailure('p-1');
    clock.advance(30_000);
    expect(retry).toHaveBeenCalledTimes(3);
  });

  test('读到之后清零，并取消还没触发的重试', () => {
    const clock = makeClock();
    const retry = vi.fn();
    const scheduler = createInspectRetryScheduler(retry, clock.setTimer, clock.clearTimer);

    scheduler.recordFailure('p-1');
    scheduler.recordFailure('p-1');
    scheduler.reset('p-1');
    clock.advance(60_000);

    expect(retry).toHaveBeenCalledTimes(0);
    expect(scheduler.getFailures('p-1')).toBe(0);
  });

  test('同一条提案短时间内失败多次，不会叠出多个定时器', () => {
    const clock = makeClock();
    const retry = vi.fn();
    const scheduler = createInspectRetryScheduler(retry, clock.setTimer, clock.clearTimer);

    // 挂载读与补读几乎同时各失败一次。
    scheduler.recordFailure('p-1');
    scheduler.recordFailure('p-1');
    expect(clock.pending.size).toBe(1);

    clock.advance(15_000);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  test('重试也计数：达到上限后不再排下一次', () => {
    const clock = makeClock();
    const retry = vi.fn();
    const scheduler = createInspectRetryScheduler(retry, clock.setTimer, clock.clearTimer);

    // 首次失败 + 每次重试都失败，直到上限。
    expect(scheduler.recordFailure('p-1')).not.toBeNull();
    for (let attempt = 1; attempt < INSPECT_MAX_RETRIES; attempt += 1) {
      clock.advance(INSPECT_RETRY_DELAYS_MS[attempt - 1]);
      scheduler.recordFailure('p-1');
    }
    expect(retry).toHaveBeenCalledTimes(INSPECT_MAX_RETRIES - 1);

    // 第 INSPECT_MAX_RETRIES 次失败：不再重试。
    expect(scheduler.recordFailure('p-1')).toBeNull();
    expect(clock.pending.size).toBe(0);
    clock.advance(10 * 60_000);
    expect(retry).toHaveBeenCalledTimes(INSPECT_MAX_RETRIES - 1);
  });

  test('不同提案各记各的', () => {
    const clock = makeClock();
    const retry = vi.fn();
    const scheduler = createInspectRetryScheduler(retry, clock.setTimer, clock.clearTimer);

    scheduler.recordFailure('p-1');
    scheduler.recordFailure('p-1');
    scheduler.recordFailure('p-2');
    expect(scheduler.getFailures('p-1')).toBe(2);
    expect(scheduler.getFailures('p-2')).toBe(1);

    clock.advance(8_000);
    // p-2 的首次重试间隔是 8 秒；p-1 已失败两次，间隔 15 秒，还没到。
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenLastCalledWith('p-2');
  });

  test('dispose 清掉全部待触发的重试（组件卸载后不再发请求）', () => {
    const clock = makeClock();
    const retry = vi.fn();
    const scheduler = createInspectRetryScheduler(retry, clock.setTimer, clock.clearTimer);

    scheduler.recordFailure('p-1');
    scheduler.recordFailure('p-2');
    scheduler.dispose();
    clock.advance(10 * 60_000);

    expect(retry).toHaveBeenCalledTimes(0);
    expect(scheduler.getFailures('p-1')).toBe(0);
  });
});
