export interface OpenClawHistorySyncTurnSnapshot {
  sessionKey: string;
  turnToken: number;
}

interface OpenClawTurnHistorySyncDependencies {
  getTurn: (sessionId: string) => OpenClawHistorySyncTurnSnapshot | undefined;
  requestHistory: (sessionKey: string, limit: number) => Promise<unknown[] | undefined>;
  handleThinkingHistory: (sessionId: string, messages: unknown[]) => void;
  handleBackfillHistory: (sessionId: string, messages: unknown[]) => void;
  /**
   * settle 消化窗口轮询回调（2026-11-09）：sessions_yield 返回后引擎转入内部
   * announce run，该窗口 agent-events 不对外广播，工具步骤只能靠拉 chat.history
   * 增量物化。与 handleBackfillHistory 分开：那边的 handleIncrementalBackfillHistory
   * 只更新已存在的 tool_result 文本，物化缺失的 tool_use/tool_result 消息要靠
   * syncToolResultsFromHistory 一线。
   */
  handleSettleBackfillHistory?: (sessionId: string, messages: unknown[]) => void;
}

const THINKING_SYNC_DEBOUNCE_MS = 250;
const TOOL_RESULT_BACKFILL_DEBOUNCE_MS = 2_000;
const SETTLE_BACKFILL_POLL_INTERVAL_MS = 2_000;
/** 只在 turn 存活时轮询（turn 结束即自停），上限纯兜底防卡死 turn 永转。 */
const SETTLE_BACKFILL_POLL_MAX_MS = 15 * 60_000;

export class OpenClawTurnHistorySync {
  private readonly thinkingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pendingThinkingToolCallIds = new Map<string, Set<string>>();
  private readonly backfillTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pendingBackfillToolCallIds = new Map<string, Set<string>>();
  private readonly settlePollTimers = new Map<string, ReturnType<typeof setInterval>>();
  private readonly settlePollStartedAt = new Map<string, number>();

  constructor(private readonly dependencies: OpenClawTurnHistorySyncDependencies) {}

  scheduleThinking(sessionId: string, toolCallId: string): void {
    this.addPending(this.pendingThinkingToolCallIds, sessionId, toolCallId);
    this.schedule(
      this.thinkingTimers,
      sessionId,
      THINKING_SYNC_DEBOUNCE_MS,
      () => this.executeThinking(sessionId),
    );
  }

  scheduleToolResultBackfill(sessionId: string, toolCallId: string): void {
    this.addPending(this.pendingBackfillToolCallIds, sessionId, toolCallId);
    this.schedule(
      this.backfillTimers,
      sessionId,
      TOOL_RESULT_BACKFILL_DEBOUNCE_MS,
      () => this.executeBackfill(sessionId),
    );
  }

  /**
   * settle 消化窗口轮询（2026-11-09）：sessions_yield 取回子代理结果后，引擎用
   * 内部 announce run 消化结果——该 run 的工具事件不走 session 事件流，主进程
   * 在窗口内收不到任何 agent-events，工具消息只能等终态 chat.final 批量回填
   * （实测 6m42s 任务里用户盯着「正在组织回答」一行字挂 4 分钟）。这里按 2s
   * 粒度拉 chat.history 增量物化消化阶段的工具步骤。幂等：重复 start 无副作用，
   * tick 检查 turn 存活与 turnToken，turn 结束（cleanupSessionTurn）即自停。
   */
  startSettleBackfillPolling(sessionId: string): void {
    if (this.settlePollTimers.has(sessionId)) return;
    const turn = this.dependencies.getTurn(sessionId);
    if (!turn?.sessionKey) return;
    this.settlePollStartedAt.set(sessionId, Date.now());
    const timer = setInterval(() => {
      void this.executeSettleBackfillPoll(sessionId, turn.sessionKey, turn.turnToken);
    }, SETTLE_BACKFILL_POLL_INTERVAL_MS);
    timer.unref?.();
    this.settlePollTimers.set(sessionId, timer);
    console.log(
      '[OpenClawRuntime] settle backfill poll started',
      `sessionId=${sessionId}`,
      `sessionKey=${turn.sessionKey}`,
    );
  }

  /**
   * 轮询是否真的在跑（2026-11-28 诊断包 4ba9b3b2）：定时器在 **且** 未超
   * SETTLE_BACKFILL_POLL_MAX_MS。超时的定时器还没等到下一次 tick 自检清理，
   * 但实质已停 —— 这里顺手清掉，让调用方随后的 start 能重新起算，而不是被
   * startSettleBackfillPolling 的幂等判断挡回去。
   */
  isSettleBackfillPollingActive(sessionId: string): boolean {
    const timer = this.settlePollTimers.get(sessionId);
    if (!timer) return false;
    const startedAt = this.settlePollStartedAt.get(sessionId);
    if (startedAt !== undefined && Date.now() - startedAt > SETTLE_BACKFILL_POLL_MAX_MS) {
      clearInterval(timer);
      this.settlePollTimers.delete(sessionId);
      this.settlePollStartedAt.delete(sessionId);
      return false;
    }
    return true;
  }

  stopSettleBackfillPolling(sessionId: string): void {
    this.clearSettlePoll(sessionId);
  }

  private clearSettlePoll(sessionId: string): void {
    const timer = this.settlePollTimers.get(sessionId);
    if (timer) clearInterval(timer);
    this.settlePollTimers.delete(sessionId);
    this.settlePollStartedAt.delete(sessionId);
  }

  private async executeSettleBackfillPoll(
    sessionId: string,
    sessionKey: string,
    turnToken: number,
  ): Promise<void> {
    const currentTurn = this.dependencies.getTurn(sessionId);
    if (!currentTurn || currentTurn.turnToken !== turnToken) {
      this.clearSettlePoll(sessionId);
      return;
    }
    const startedAt = this.settlePollStartedAt.get(sessionId);
    if (startedAt !== undefined && Date.now() - startedAt > SETTLE_BACKFILL_POLL_MAX_MS) {
      this.clearSettlePoll(sessionId);
      return;
    }

    try {
      const messages = await this.dependencies.requestHistory(sessionKey, 50);
      const turnAfterFetch = this.dependencies.getTurn(sessionId);
      if (!messages
        || !turnAfterFetch
        || turnAfterFetch.turnToken !== turnToken) {
        return;
      }
      this.dependencies.handleSettleBackfillHistory?.(sessionId, messages);
    } catch (error) {
      console.warn('[OpenClawRuntime] settle backfill poll chat.history fetch failed:', error);
    }
  }

  clearSession(sessionId: string): void {
    this.clearTimer(this.thinkingTimers, sessionId);
    this.clearTimer(this.backfillTimers, sessionId);
    this.clearSettlePoll(sessionId);
    this.pendingThinkingToolCallIds.delete(sessionId);
    this.pendingBackfillToolCallIds.delete(sessionId);
  }

  dispose(): void {
    for (const timer of [...this.thinkingTimers.values(), ...this.backfillTimers.values()]) {
      clearTimeout(timer);
    }
    this.thinkingTimers.clear();
    this.backfillTimers.clear();
    this.pendingThinkingToolCallIds.clear();
    this.pendingBackfillToolCallIds.clear();
    for (const timer of this.settlePollTimers.values()) {
      clearInterval(timer);
    }
    this.settlePollTimers.clear();
    this.settlePollStartedAt.clear();
  }

  private addPending(
    pendingBySession: Map<string, Set<string>>,
    sessionId: string,
    toolCallId: string,
  ): void {
    const pending = pendingBySession.get(sessionId) ?? new Set<string>();
    pending.add(toolCallId);
    pendingBySession.set(sessionId, pending);
  }

  private schedule(
    timers: Map<string, ReturnType<typeof setTimeout>>,
    sessionId: string,
    delayMs: number,
    execute: () => Promise<void>,
  ): void {
    this.clearTimer(timers, sessionId);
    timers.set(sessionId, setTimeout(() => {
      timers.delete(sessionId);
      void execute();
    }, delayMs));
  }

  private clearTimer(
    timers: Map<string, ReturnType<typeof setTimeout>>,
    sessionId: string,
  ): void {
    const timer = timers.get(sessionId);
    if (timer) clearTimeout(timer);
    timers.delete(sessionId);
  }

  private async executeThinking(sessionId: string): Promise<void> {
    const pending = this.pendingThinkingToolCallIds.get(sessionId);
    if (!pending?.size) return;

    const toolCallIds = new Set(pending);
    pending.clear();
    const turn = this.dependencies.getTurn(sessionId);
    if (!turn?.sessionKey) return;

    try {
      const messages = await this.dependencies.requestHistory(
        turn.sessionKey,
        Math.min(toolCallIds.size * 3 + 5, 30),
      );
      const currentTurn = this.dependencies.getTurn(sessionId);
      if (!messages || currentTurn?.turnToken !== turn.turnToken) return;
      this.dependencies.handleThinkingHistory(sessionId, messages);
    } catch (error) {
      console.warn('[OpenClawRuntime] tool-boundary thinking history sync failed:', error);
    } finally {
      if (this.pendingThinkingToolCallIds.get(sessionId)?.size && this.dependencies.getTurn(sessionId)) {
        this.schedule(
          this.thinkingTimers,
          sessionId,
          THINKING_SYNC_DEBOUNCE_MS,
          () => this.executeThinking(sessionId),
        );
      }
    }
  }

  private async executeBackfill(sessionId: string): Promise<void> {
    const pending = this.pendingBackfillToolCallIds.get(sessionId);
    if (!pending?.size) return;

    const toolCallIds = new Set(pending);
    pending.clear();
    const turn = this.dependencies.getTurn(sessionId);
    if (!turn?.sessionKey) {
      this.pendingBackfillToolCallIds.delete(sessionId);
      return;
    }

    try {
      const messages = await this.dependencies.requestHistory(
        turn.sessionKey,
        Math.min(toolCallIds.size * 3 + 5, 30),
      );
      const currentTurn = this.dependencies.getTurn(sessionId);
      if (!messages || currentTurn?.turnToken !== turn.turnToken) return;
      this.dependencies.handleBackfillHistory(sessionId, messages);
    } catch (error) {
      console.warn('[OpenClawRuntime] incremental backfill chat.history fetch failed:', error);
      const currentPending = this.pendingBackfillToolCallIds.get(sessionId) ?? new Set<string>();
      toolCallIds.forEach((toolCallId) => currentPending.add(toolCallId));
      this.pendingBackfillToolCallIds.set(sessionId, currentPending);
    } finally {
      if (this.pendingBackfillToolCallIds.get(sessionId)?.size && this.dependencies.getTurn(sessionId)) {
        this.schedule(
          this.backfillTimers,
          sessionId,
          TOOL_RESULT_BACKFILL_DEBOUNCE_MS,
          () => this.executeBackfill(sessionId),
        );
      }
    }
  }
}
