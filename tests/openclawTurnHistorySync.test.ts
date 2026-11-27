import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OpenClawTurnHistorySync } from '../src/main/libs/agentEngine/openclawTurnHistorySync';

interface Harness {
  sync: OpenClawTurnHistorySync;
  getTurn: ReturnType<typeof vi.fn>;
  requestHistory: ReturnType<typeof vi.fn>;
  handleSettleBackfillHistory: ReturnType<typeof vi.fn>;
}

const createHarness = (turn = { sessionKey: 'agent:main:session-1', turnToken: 7 }): Harness => {
  const getTurn = vi.fn(() => turn);
  const requestHistory = vi.fn(async () => [] as unknown[]);
  const handleSettleBackfillHistory = vi.fn();
  const sync = new OpenClawTurnHistorySync({
    getTurn,
    requestHistory,
    handleThinkingHistory: vi.fn(),
    handleBackfillHistory: vi.fn(),
    handleSettleBackfillHistory,
  });
  return { sync, getTurn, requestHistory, handleSettleBackfillHistory };
};

describe('OpenClawTurnHistorySync settle 窗口轮询', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('start 后按 2s 间隔拉 chat.history 并交给 settle 回调', async () => {
    const { sync, requestHistory, handleSettleBackfillHistory } = createHarness();
    sync.startSettleBackfillPolling('session-1');

    await vi.advanceTimersByTimeAsync(2_000);
    expect(requestHistory).toHaveBeenCalledTimes(1);
    // 终态批量回填同款 limit
    expect(requestHistory).toHaveBeenCalledWith('agent:main:session-1', 50);
    expect(handleSettleBackfillHistory).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(handleSettleBackfillHistory).toHaveBeenCalledTimes(2);
    sync.stopSettleBackfillPolling('session-1');
  });

  it('turn 消失（chat.final → cleanupSessionTurn）后轮询自停', async () => {
    const { sync, getTurn, requestHistory } = createHarness();
    sync.startSettleBackfillPolling('session-1');

    await vi.advanceTimersByTimeAsync(2_000);
    expect(requestHistory).toHaveBeenCalledTimes(1);

    getTurn.mockReturnValue(undefined);
    await vi.advanceTimersByTimeAsync(6_000);
    // turn 没了的第一个 tick 就停了，之后不再拉
    expect(requestHistory).toHaveBeenCalledTimes(1);
  });

  it('turnToken 变化（新一轮顶掉）后自停', async () => {
    const { sync, getTurn, requestHistory } = createHarness();
    sync.startSettleBackfillPolling('session-1');

    getTurn.mockReturnValue({ sessionKey: 'agent:main:session-1', turnToken: 8 });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(requestHistory).not.toHaveBeenCalled();
  });

  it('重复 start 幂等，只挂一个 interval；无 turn 时不 start', async () => {
    const { sync, requestHistory } = createHarness();
    sync.startSettleBackfillPolling('session-1');
    sync.startSettleBackfillPolling('session-1');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(requestHistory).toHaveBeenCalledTimes(1);
    sync.stopSettleBackfillPolling('session-1');

    const noTurn = createHarness();
    noTurn.getTurn.mockReturnValue(undefined);
    noTurn.sync.startSettleBackfillPolling('session-2');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(noTurn.requestHistory).not.toHaveBeenCalled();
  });

  it('拉取抛错不杀轮询，下一 tick 照常', async () => {
    const { sync, requestHistory, handleSettleBackfillHistory } = createHarness();
    requestHistory.mockRejectedValueOnce(new Error('gateway 5xx'));
    sync.startSettleBackfillPolling('session-1');

    await vi.advanceTimersByTimeAsync(2_000);
    expect(handleSettleBackfillHistory).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(handleSettleBackfillHistory).toHaveBeenCalledTimes(1);
    sync.stopSettleBackfillPolling('session-1');
  });

  it('拉取期间 turn 结束：结果丢弃，不再喂回调', async () => {
    const { sync, getTurn, requestHistory, handleSettleBackfillHistory } = createHarness();
    let resolveFetch: (value: unknown[]) => void = () => {};
    requestHistory.mockImplementationOnce(async () => new Promise((resolve) => {
      resolveFetch = resolve;
    }));
    sync.startSettleBackfillPolling('session-1');

    const tick = vi.advanceTimersByTimeAsync(2_000);
    getTurn.mockReturnValue(undefined);
    resolveFetch([{ role: 'toolResult', toolCallId: 'call-1' }]);
    await tick;
    expect(handleSettleBackfillHistory).not.toHaveBeenCalled();
  });

  it('clearSession 立即停轮询（turn 清理路径显式停止）', async () => {
    const { sync, requestHistory } = createHarness();
    sync.startSettleBackfillPolling('session-1');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(requestHistory).toHaveBeenCalledTimes(1);

    sync.clearSession('session-1');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(requestHistory).toHaveBeenCalledTimes(1);
  });

  it('15 分钟硬上限后自停（兜底防卡死 turn 永转）', async () => {
    const { sync, requestHistory } = createHarness();
    sync.startSettleBackfillPolling('session-1');

    // 放完 15 分钟 + 一点余量，cap 生效后的 tick 不该再拉
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 2_000);
    const callsAtCap = requestHistory.mock.calls.length;
    expect(callsAtCap).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(requestHistory.mock.calls.length).toBe(callsAtCap);
  });
});
