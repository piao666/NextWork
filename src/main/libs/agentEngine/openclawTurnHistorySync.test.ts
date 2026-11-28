import { afterEach, expect, test, vi } from 'vitest';

import { OpenClawTurnHistorySync } from './openclawTurnHistorySync';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('batches tool-boundary thinking requests and uses the current turn token', async () => {
  vi.useFakeTimers();
  const messages = [{ role: 'assistant', content: 'history' }];
  const requestHistory = vi.fn(async () => messages);
  const handleThinkingHistory = vi.fn();
  const sync = new OpenClawTurnHistorySync({
    getTurn: () => ({ sessionKey: 'agent:main:session-1', turnToken: 1 }),
    requestHistory,
    handleThinkingHistory,
    handleBackfillHistory: vi.fn(),
  });

  sync.scheduleThinking('session-1', 'call-read');
  sync.scheduleThinking('session-1', 'call-exec');
  await vi.advanceTimersByTimeAsync(250);

  expect(requestHistory).toHaveBeenCalledTimes(1);
  expect(requestHistory).toHaveBeenCalledWith('agent:main:session-1', 11);
  expect(handleThinkingHistory).toHaveBeenCalledWith('session-1', messages);
});

test('drops history returned for a stale turn', async () => {
  vi.useFakeTimers();
  let turnToken = 1;
  let resolveHistory: ((messages: unknown[]) => void) | undefined;
  const requestHistory = vi.fn(() => new Promise<unknown[]>((resolve) => {
    resolveHistory = resolve;
  }));
  const handleThinkingHistory = vi.fn();
  const sync = new OpenClawTurnHistorySync({
    getTurn: () => ({ sessionKey: 'agent:main:session-1', turnToken }),
    requestHistory,
    handleThinkingHistory,
    handleBackfillHistory: vi.fn(),
  });

  sync.scheduleThinking('session-1', 'call-read');
  await vi.advanceTimersByTimeAsync(250);
  turnToken = 2;
  resolveHistory?.([{ role: 'assistant', content: 'stale' }]);
  await Promise.resolve();

  expect(handleThinkingHistory).not.toHaveBeenCalled();
});

test('retries failed tool-result history backfill with the original tool IDs', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const messages = [{ role: 'toolResult', toolCallId: 'call-read', content: 'result' }];
  const requestHistory = vi.fn()
    .mockRejectedValueOnce(new Error('temporary failure'))
    .mockResolvedValueOnce(messages);
  const handleBackfillHistory = vi.fn();
  const sync = new OpenClawTurnHistorySync({
    getTurn: () => ({ sessionKey: 'agent:main:session-1', turnToken: 1 }),
    requestHistory,
    handleThinkingHistory: vi.fn(),
    handleBackfillHistory,
  });

  sync.scheduleToolResultBackfill('session-1', 'call-read');
  await vi.advanceTimersByTimeAsync(2_000);
  await vi.advanceTimersByTimeAsync(2_000);

  expect(requestHistory).toHaveBeenCalledTimes(2);
  expect(handleBackfillHistory).toHaveBeenCalledWith('session-1', messages);
});

test('clearSession cancels pending work for that session', async () => {
  vi.useFakeTimers();
  const requestHistory = vi.fn(async () => []);
  const sync = new OpenClawTurnHistorySync({
    getTurn: () => ({ sessionKey: 'agent:main:session-1', turnToken: 1 }),
    requestHistory,
    handleThinkingHistory: vi.fn(),
    handleBackfillHistory: vi.fn(),
  });

  sync.scheduleThinking('session-1', 'call-read');
  sync.scheduleToolResultBackfill('session-1', 'call-read');
  sync.clearSession('session-1');
  await vi.runAllTimersAsync();

  expect(requestHistory).not.toHaveBeenCalled();
});

/**
 * 2026-11-28 诊断包 4ba9b3b2：settle 轮询是唤醒轮工具行唯一的物化通道，但它随
 * yield 轮的 turn 存活、且有 15 分钟上限。唤醒轮的事件到达时靠
 * isSettleBackfillPollingActive 判活决定要不要重启 —— 下面几条把这个判活钉住。
 */
const createSettleSync = (overrides: Partial<ConstructorParameters<typeof OpenClawTurnHistorySync>[0]> = {}) => {
  const requestHistory = vi.fn(async () => []);
  const handleSettleBackfillHistory = vi.fn();
  let turnPresent = true;
  const sync = new OpenClawTurnHistorySync({
    getTurn: () => (turnPresent ? { sessionKey: 'agent:main:session-1', turnToken: 7 } : undefined),
    requestHistory,
    handleThinkingHistory: vi.fn(),
    handleBackfillHistory: vi.fn(),
    handleSettleBackfillHistory,
    ...overrides,
  });
  return {
    sync,
    requestHistory,
    handleSettleBackfillHistory,
    removeTurn: () => { turnPresent = false; },
  };
};

test('settle poll reports active while running and an active poll does not restart its interval', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const { requestHistory, sync } = createSettleSync();

  expect(sync.isSettleBackfillPollingActive('session-1')).toBe(false);
  sync.startSettleBackfillPolling('session-1');
  expect(sync.isSettleBackfillPollingActive('session-1')).toBe(true);

  // 判活为真时调用方不得重启：否则每次事件都把 2s 间隔清零，事件一密集轮询就
  // 一直凑不满间隔、一次都跑不了。走 1.5s 后再判活，间隔不得被重置。
  await vi.advanceTimersByTimeAsync(1_500);
  if (sync.isSettleBackfillPollingActive('session-1')) {
    sync.startSettleBackfillPolling('session-1');
  }
  await vi.advanceTimersByTimeAsync(600);
  expect(requestHistory).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(2_000);
  expect(requestHistory).toHaveBeenCalledTimes(2);
  expect(requestHistory).toHaveBeenCalledWith('agent:main:session-1', 50);
});

test('settle poll past its 15-minute cap is reported inactive, cleared, and can restart from a fresh clock', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const { requestHistory, sync } = createSettleSync();

  sync.startSettleBackfillPolling('session-1');
  await vi.advanceTimersByTimeAsync(15 * 60_000 + 2_000);
  expect(sync.isSettleBackfillPollingActive('session-1')).toBe(false);

  // 现场形态：子任务排了 24 分钟，唤醒轮才到。僵尸定时器已被上一行判活清掉，
  // 这里 start 必须能重新起算并恢复轮询 —— 而不是被幂等判断挡回去。
  const requestsBefore = requestHistory.mock.calls.length;
  sync.startSettleBackfillPolling('session-1');
  await vi.advanceTimersByTimeAsync(2_000);
  expect(requestHistory.mock.calls.length).toBeGreaterThan(requestsBefore);
  expect(sync.isSettleBackfillPollingActive('session-1')).toBe(true);
});

test('settle poll delivers history to the settle backfill handler and stops itself once the turn is gone', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const messages = [{ role: 'assistant', content: [{ type: 'toolCall', id: 'call-1', name: 'exec' }] }];
  const { handleSettleBackfillHistory, removeTurn, requestHistory, sync } = createSettleSync({
    requestHistory: vi.fn(async () => messages),
  });

  sync.startSettleBackfillPolling('session-1');
  await vi.advanceTimersByTimeAsync(2_000);
  expect(handleSettleBackfillHistory).toHaveBeenCalledWith('session-1', messages);

  // turn 结束即自停（cleanupSessionTurn 的契约）：不能给下一个 turn 漏轮询。
  removeTurn();
  await vi.advanceTimersByTimeAsync(10_000);
  const callsAfterStop = requestHistory.mock.calls.length;
  expect(sync.isSettleBackfillPollingActive('session-1')).toBe(false);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(requestHistory.mock.calls.length).toBe(callsAfterStop);
});
