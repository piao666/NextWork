import crypto from 'node:crypto';

import type { SubagentMessageStore } from '../../../subagentMessageStore';
import type { SubagentRun, SubagentRunStore, SubagentRunWithParent } from '../../../subagentRunStore';
import { sanitizeUserVisibleBrandText } from '../../userVisibleBranding';
import { CHAT_HISTORY_TEXT_MAX_CHARS } from '../chatHistoryMaxChars';
import {
  parseSubagentGatewayHistoryMessages,
  type SubagentCoworkMessage,
} from './historyParser';
import { parseAgentIdFromSubagentSessionKey } from './sessionKeys';

const resolveSpawnDisplayLabel = (...sources: Array<Record<string, unknown> | null | undefined>): string | null => {
  for (const source of sources) {
    const explicitLabel = typeof source?.label === 'string' ? source.label.trim() : '';
    if (explicitLabel) return explicitLabel;
    const taskName = typeof source?.taskName === 'string' ? source.taskName.trim() : '';
    if (taskName) return taskName;
  }
  return null;
};

export type GatewayClientLike = {
  request: <T = Record<string, unknown>>(
    method: string,
    params?: unknown,
    opts?: { expectFinal?: boolean; timeoutMs?: number | null },
  ) => Promise<T>;
};

interface GatewaySessionDeleteTask {
  sessionKey: string;
  attempt: number;
}

export interface SubagentChildSessionMaterializeParams {
  runId: string;
  childCoworkSessionId: string;
  parentSessionId: string;
  childSessionKey: string;
  agentId: string;
  task: string | null;
  label: string | null;
  status: 'running' | 'done' | 'error';
  createdAt: number;
}

export type SubagentChildSessionCandidateParams = Omit<
  SubagentChildSessionMaterializeParams,
  'childCoworkSessionId'
>;

const GATEWAY_SESSION_DELETE_CONCURRENCY = 2;
const GATEWAY_SESSION_DELETE_MAX_ATTEMPTS = 3;
const GATEWAY_SESSION_DELETE_BASE_DELAY_MS = 5_000;
const GATEWAY_SESSION_DELETE_MAX_DELAY_MS = 20_000;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
};

/**
 * Encapsulates all subagent (child session) tracking logic:
 * state maps, lifecycle detection, history fetching, and persistence.
 *
 * All in-memory maps are keyed by toolCallId (unique per spawn invocation)
 * to avoid collisions when multiple subagents share the same agentId.
 */
export class SubagentTracker {
  /** tasks.list 对账冷却（ms）——握手 / stale 兜底都触发，别打爆网关。 */
  private static readonly RECONCILE_COOLDOWN_MS = 30_000;
  /** tasks.list 对账翻页上限（10 页 × 500 条 = 5000 任务封顶）。 */
  private static readonly RECONCILE_MAX_PAGES = 10;
  /** 对账单飞 + 冷却时间戳。 */
  private reconcileInFlight = false;
  private lastReconcileAtMs = 0;

  /** Maps toolCallId → OpenClaw session key for the subagent session */
  private readonly subagentSessionKeys = new Map<string, string>();
  /** Maps toolCallId → collected conversation messages (CoworkMessage format) */
  private readonly subagentMessages = new Map<string, SubagentCoworkMessage[]>();

  /**
   * 缓存来源标记：值为 true 的 run，其 subagentMessages 来自 fetchSubagentHistory
   * 的网关历史快照（可能拉在 run 进行中、缺终稿），终态时不得整批钉进库
   * （2026-11-24 会话 28dac134：子代理卡片永远看不到终稿的真因）。
   */
  private readonly historySnapshotCacheRunIds = new Set<string>();
  /** Maps toolCallId → agentId for correlating spawn start → result */
  private readonly subagentToolCallIdToAgentId = new Map<string, string>();
  /** Maps toolCallId → lifecycle status */
  private readonly subagentStatus = new Map<string, 'running' | 'done' | 'error'>();
  /** Reverse map: agentId → Set of toolCallIds (for lookups from sessions_resume args) */
  private readonly agentIdToToolCallIds = new Map<string, Set<string>>();
  /** Run ids explicitly deleted by the user. Suppresses late spawn/backfill re-inserts. */
  private readonly deletedSubagentRunIds = new Set<string>();
  private readonly gatewaySessionDeleteQueue = new Map<string, GatewaySessionDeleteTask>();
  private readonly gatewaySessionDeleteInFlight = new Set<string>();
  private readonly gatewaySessionDeleteRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Pending spawn info stored at tool start, used for DB insertion when result arrives */
  private readonly pendingSpawnInfo = new Map<string, {
    agentId: string;
    task: string | null;
    label: string | null;
    parentSessionId: string;
    createdAt: number;
  }>();

  constructor(
    private readonly store: SubagentRunStore,
    private readonly messageStore: SubagentMessageStore | null,
    private readonly getGatewayClient: () => GatewayClientLike | null,
    private readonly onChildSessionMaterialized?: (params: SubagentChildSessionMaterializeParams) => void,
    private readonly shouldMaterializeChildSession?: (params: SubagentChildSessionCandidateParams) => boolean,
    /**
     * 【2026-11-18 e5ad5292】引擎 task 终态收口时对物化子会话做 finalize
     * （状态 + complete/error 事件），与 adapter 侧 tryMarkTerminalFromSessionKey
     * 成功后的 finalizePassive 同一条收尾链。可选：测试桩 / 无 store 降级可不传。
     */
    private readonly onChildSessionFinalized?: (sessionKey: string, status: 'done' | 'error') => void,
    /** 11-12 技能静态加密:加密技能目录名(子代理历史 tool_result 遮蔽判据)。 */
    private readonly getEncryptedSkillDirNames?: () => ReadonlySet<string>,
  ) {}

  // ── Event hooks (called by adapter at key points) ──────────────────────

  /**
   * Called when a sessions_spawn tool call starts.
   *
   * 2026-11-13 产品要求「子 agent 一执行就要在任务面板可见」：onToolStart
   * 即插入 running 占位行，不再等 spawn result 才入库。此前 result 经常晚于
   * yield 数秒才回来（见 adapter 15686 竞态注释），窗口期内面板整段空白。
   *
   * 占位行不预写 subagentStatus——commitSpawnResult 的 already-committed
   * 早退分支会跳过 existingRun 分支的物化链路（childCoworkSessionId 生成 +
   * onChildSessionMaterialized 回调）；留空让 result 到达时走 existingRun
   * 分支补 sessionKey / 终态 / 物化。stale-running 兜底不误伤：占位期
   * pendingSpawnInfo 必有登记。崩溃残留的占位行由重启后的
   * listSubagentRuns stale 检测（memoryStatus + pendingSpawnInfo 双无）收口为
   * error。
   */
  onToolStart(
    toolCallId: string,
    args: Record<string, unknown>,
    sessionId: string,
  ): void {
    this.deletedSubagentRunIds.delete(toolCallId);
    const agentId = typeof args?.agentId === 'string' && args.agentId
      ? args.agentId
      : typeof args?.taskName === 'string' && args.taskName
        ? args.taskName
        : typeof args?.label === 'string' && args.label
          ? args.label
          : toolCallId;
    if (agentId) {
      this.registerPendingSpawn(toolCallId, args, sessionId, agentId, Date.now());
    }
  }

  /**
   * Called when a sessions_spawn tool result arrives (non-empty).
   * Creates the DB record with the correct status based on the result.
   */
  onSpawnResult(toolCallId: string, resultText: string, _args: Record<string, unknown>): void {
    if (!resultText) return;
    if (this.deletedSubagentRunIds.has(toolCallId)) return;
    if (!this.subagentToolCallIdToAgentId.has(toolCallId)) return;
    try {
      const parsed = JSON.parse(resultText);
      this.commitSpawnResult(toolCallId, parsed);
    } catch { /* result may not be JSON */ }
  }

  /**
   * Called when backfill retrieves a sessions_spawn tool result text.
   * Creates the DB record if not already done.
   */
  onBackfillResult(toolCallId: string, text: string): void {
    if (this.deletedSubagentRunIds.has(toolCallId)) return;
    if (!this.subagentToolCallIdToAgentId.has(toolCallId)) return;
    try {
      const parsed = JSON.parse(text);
      this.commitSpawnResult(toolCallId, parsed);
    } catch { /* not JSON */ }
  }

  /**
   * Reconstructs a sessions_spawn run from authoritative chat.history. This is
   * used when the realtime tool event was missed after sessions_yield.
   */
  onHistorySpawnResult(params: {
    toolCallId: string;
    args: Record<string, unknown>;
    resultText: string;
    parentSessionId: string;
    createdAt?: number;
  }): void {
    const { toolCallId, args, resultText, parentSessionId } = params;
    if (!resultText) return;
    if (this.deletedSubagentRunIds.has(toolCallId)) return;

    try {
      const parsed = JSON.parse(resultText);
      const childSessionKey = typeof parsed?.childSessionKey === 'string' ? parsed.childSessionKey : '';
      const agentId = this.resolveSpawnAgentId(args, childSessionKey, toolCallId);
      if (!agentId) return;
      this.registerPendingSpawn(toolCallId, args, parentSessionId, agentId, params.createdAt ?? Date.now());
      this.commitSpawnResult(toolCallId, parsed);
      // 【2026-11-27 会话 e3c8ac06】从历史重建的 spawn，它的子会话终态事件很可能
      // **早于**回填就已到达并被丢弃（回填走终态 chat.history，天然晚于子任务
      // 跑完）。这条 run 于是挂着「运行中」直到下次重连才被 stale 兜底对账。
      // 入库后主动对一次账：引擎任务账本已是终态 → 当场收口；仍在跑 →
      // settleFromEngineTask 对 running 返回 null 不动。走现成的冷却 + 单飞通道，
      // 高频重放不会打爆网关。
      if (childSessionKey.trim()) {
        void this.reconcileRunningRunsWithEngine();
      }
    } catch { /* result may not be JSON */ }
  }

  /**
   * Called when sessions_resume or sessions_read tool result arrives.
   * Marks matching subagent(s) as done.
   */
  onResumeOrReadResult(args: Record<string, unknown>): void {
    const agentId = typeof args?.agentId === 'string' ? args.agentId : '';
    if (!agentId) return;
    const toolCallIds = this.agentIdToToolCallIds.get(agentId);
    if (!toolCallIds) return;
    for (const tcId of toolCallIds) {
      if (this.subagentStatus.get(tcId) === 'running') {
        this.logTerminalState('resume/read', tcId, 'done');
        this.subagentStatus.set(tcId, 'done');
        this.store.updateSubagentRunStatus(tcId, 'done', Date.now());
        // Persist cached messages now that completion is confirmed
        this.tryPersistCachedMessages(tcId);
      }
    }
  }

  /**
   * Detects announce-style runIds that signal subagent completion.
   * Announce runIds follow the pattern: announce:v<N>:agent:<parent>:subagent:<uuid>:<runUuid>
   * Returns true if the runId was an announce pattern (even if no matching subagent was found).
   */
  tryMarkDoneFromAnnounceRunId(runId: string): boolean {
    const match = runId.match(/^announce:.*:subagent:([0-9a-f-]+)/i);
    if (!match) return false;
    const subagentUuid = match[1];
    for (const [toolCallId, sessionKey] of this.subagentSessionKeys) {
      if (sessionKey.includes(subagentUuid)) {
        if (this.subagentStatus.get(toolCallId) !== 'done') {
          this.logTerminalState('announce', toolCallId, 'done');
          this.subagentStatus.set(toolCallId, 'done');
          this.store.updateSubagentRunStatus(toolCallId, 'done', Date.now());
          console.log('[SubagentTracker] marked subagent as done via announce:', toolCallId);
          // Persist cached messages now that completion is confirmed
          this.tryPersistCachedMessages(toolCallId);
        }
        return true;
      }
    }
    console.debug('[SubagentTracker] announce runId detected but no matching subagent:', runId);
    return true;
  }

  /**
   * Child session lifecycle events use the subagent's own sessionKey, not the
   * parent announce runId. Mark the matching parent run terminal before the
   * adapter drops the event as an unknown local session.
   */
  tryMarkTerminalFromSessionKey(
    sessionKey: string,
    status: 'done' | 'error',
  ): boolean {
    if (!sessionKey) return false;
    for (const [toolCallId, childSessionKey] of this.subagentSessionKeys) {
      if (childSessionKey !== sessionKey) continue;
      const currentStatus = this.subagentStatus.get(toolCallId);
      if (currentStatus === 'done' && status === 'error') {
        return true;
      }
      if (currentStatus !== status) {
        this.logTerminalState('session-key', toolCallId, status);
        this.subagentStatus.set(toolCallId, status);
        this.store.updateSubagentRunStatus(toolCallId, status, Date.now());
        console.log('[SubagentTracker] marked subagent as terminal via session key:', toolCallId, status);
        this.tryPersistCachedMessages(toolCallId);
      }
      return true;
    }
    return false;
  }

  // ── 引擎任务账本桥接（2026-11-18 会话 e5ad5292 翻案） ────────────────────

  /**
   * 引擎 ws `task` 事件入口（adapter handleGatewayEvent 的 'task' 分支）。
   *
   * 【背景】引擎侧 subagent 任务（sessions_spawn）终态——尤其 timed_out——
   * 只写引擎任务账本并广播 task 事件，客户端此前没有消费分支，白白丢弃；
   * subagent_runs 于是永远挂 running，直到 app 重启后用户打开会话、
   * listSubagentRuns 的 stale 兜底批量置 error 且 endedAt=Date.now()，
   * 「左侧显示失败但文件已生成」和 3 小时虚高时长都是这么来的。
   *
   * payload 形状（gateway task-summary.ts TaskEventPayload）：
   *   { action: 'upserted', task: TaskSummary }
   *   { action: 'deleted', taskId } / { action: 'restored' } —— 与 run 行
   *   状态无关，不处理。
   * TaskSummary 里与本桥相关的字段：childSessionKey（与 subagent_runs.
   *   session_key 同源）、status（ledger 口径）、endedAt/updatedAt（引擎毫秒）。
   */
  onTaskEvent(payload: unknown): void {
    if (!isRecord(payload) || payload.action !== 'upserted') return;
    const task = isRecord(payload.task) ? payload.task : null;
    if (!task) return;
    this.settleFromEngineTask(task);
  }

  /**
   * 对账兜底（补丢掉的 task 帧）：把 DB 里 running / stale 误标 error 的
   * subagent run 按 childSessionKey 对回引擎 tasks.list 的任务账本。
   *
   * 触发点：网关握手成功（引擎重启 / ws 重连后事件断档的补课）、stale 兜底
   * 落库之后。30s 冷却 + 单飞，列表查询这类高频路径不会打爆网关；引擎不可达
   * 时静默返回，下次再试。
   */
  async reconcileRunningRunsWithEngine(): Promise<void> {
    if (this.reconcileInFlight) return;
    const now = Date.now();
    if (now - this.lastReconcileAtMs < SubagentTracker.RECONCILE_COOLDOWN_MS) return;
    this.lastReconcileAtMs = now;
    this.reconcileInFlight = true;
    try {
      if (!this.store || typeof this.store.listSubagentRunsByStatuses !== 'function') return;

      const candidates = this.store.listSubagentRunsByStatuses(['running', 'error'])
        .filter((run) => Boolean(run.sessionKey));
      if (candidates.length === 0) return;

      const client = this.getGatewayClient();
      if (!client) return;

      // tasks.list 按最后活动分页；拉全量（上限 10 页 × 500）后本地按
      // childSessionKey 对账。引擎任务账本按 runRetentionDays 轮转，老行
      // 查不到就不动——对账只收口「引擎说终态」的行，绝不凭空判死。
      const engineTasks = new Map<string, Record<string, unknown>>();
      let cursor: string | undefined;
      for (let page = 0; page < SubagentTracker.RECONCILE_MAX_PAGES; page++) {
        const result = await client.request<{ tasks?: unknown[]; nextCursor?: string }>(
          'tasks.list',
          { limit: 500, ...(cursor ? { cursor } : {}) },
          { timeoutMs: 30_000 },
        );
        for (const task of Array.isArray(result?.tasks) ? result.tasks : []) {
          if (
            isRecord(task)
            && typeof task.childSessionKey === 'string'
            && task.childSessionKey.trim() !== ''
          ) {
            engineTasks.set(task.childSessionKey, task);
          }
        }
        cursor = typeof result?.nextCursor === 'string' ? result.nextCursor : undefined;
        if (!cursor) break;
      }
      if (engineTasks.size === 0) return;

      let settled = 0;
      for (const run of candidates) {
        const task = engineTasks.get(run.sessionKey as string);
        if (!task) continue;
        // running 行按引擎终态收口；error 行只可能被翻案成 done
        //（settleFromEngineTask 的 done 不回退闸兜着）。engine 侧仍 running /
        // 查无此行 → 不动。
        if (this.settleFromEngineTask(task)) settled++;
      }
      if (settled > 0) {
        console.log('[SubagentTracker] engine task reconcile settled', settled, 'run(s)');
      }
    } catch (error) {
      console.warn('[SubagentTracker] engine task reconcile failed:', error);
    } finally {
      this.reconcileInFlight = false;
    }
  }

  /**
   * 按引擎 TaskSummary 收口一条 run。返回结算结果（含 sessionKey 供调用方
   * finalize），未结算返回 null。
   *
   * 状态映射：completed → done；failed / timed_out / cancelled → error；
   * queued / running / 未知 → 不动。
   *
   * 闸门（沿用既有口径，别改出新问题）：
   *  - done 不回退：本地已是 done 而引擎说失败 → 保持 done（引擎可能是
   *    kill-then-retry 的旧终态；tryMarkTerminalFromSessionKey 同规矩）。
   *  - 终态相同且已有 endedAt 的行不重写（防重复 upsert 反复刷新 ended_at；
   *    引擎侧还有 summary 哈希去重，双保险）。
   *  - endedAt 用引擎值（endedAt ?? updatedAt），缺了才退 Date.now()。
   */
  private settleFromEngineTask(
    task: Record<string, unknown>,
  ): { sessionKey: string; status: 'done' | 'error' } | null {
    const childSessionKey = typeof task.childSessionKey === 'string' ? task.childSessionKey.trim() : '';
    if (!childSessionKey) return null;

    const ledgerStatus = task.status;
    const status: 'done' | 'error' | null = ledgerStatus === 'completed'
      ? 'done'
      : (ledgerStatus === 'failed' || ledgerStatus === 'timed_out' || ledgerStatus === 'cancelled')
        ? 'error'
        : null;
    if (!status) return null;

    const toolCallId = this.resolveRunIdByChildSessionKey(childSessionKey);
    if (!toolCallId || this.deletedSubagentRunIds.has(toolCallId)) return null;

    const memoryStatus = this.subagentStatus.get(toolCallId);
    const dbRun = typeof this.store?.getSubagentRun === 'function'
      ? this.store.getSubagentRun(toolCallId)
      : null;
    const currentStatus = memoryStatus ?? dbRun?.status;
    if (!currentStatus) return null;
    if (currentStatus === 'done' && status === 'error') return null;
    if (currentStatus === status && dbRun?.endedAt != null) return null;

    const endedAt = this.resolveEngineTaskEndedAt(task);
    this.subagentSessionKeys.set(toolCallId, childSessionKey);
    this.subagentStatus.set(toolCallId, status);
    this.store.updateSubagentRunStatus(toolCallId, status, endedAt);
    this.logTerminalState('engine-task', toolCallId, status);
    this.tryPersistCachedMessages(toolCallId);
    this.onChildSessionFinalized?.(childSessionKey, status);
    return { sessionKey: childSessionKey, status };
  }

  /** 内存优先、DB 兜底，按 childSessionKey 找 run 行 id。 */
  private resolveRunIdByChildSessionKey(childSessionKey: string): string | null {
    for (const [toolCallId, sessionKey] of this.subagentSessionKeys) {
      if (sessionKey === childSessionKey) return toolCallId;
    }
    if (this.store && typeof this.store.findSubagentRunBySessionKey === 'function') {
      try {
        return this.store.findSubagentRunBySessionKey(childSessionKey)?.id ?? null;
      } catch (error) {
        console.warn('[SubagentTracker] findSubagentRunBySessionKey failed:', error);
      }
    }
    return null;
  }

  /** 引擎时间戳（TaskSummary 允许 number|string），坏值退 Date.now()。 */
  private resolveEngineTaskEndedAt(task: Record<string, unknown>): number {
    for (const field of ['endedAt', 'updatedAt'] as const) {
      const raw = task[field];
      const parsed = typeof raw === 'number'
        ? (Number.isFinite(raw) && raw > 0 ? raw : null)
        : typeof raw === 'string' && raw.trim() !== ''
          ? (Number.isFinite(Number(raw)) && Number(raw) > 0 ? Number(raw) : null)
          : null;
      if (parsed != null) return parsed;
    }
    return Date.now();
  }

  /**
   * stale 兜底的 endedAt：有持久化消息用最后一条消息时间（分身断流前的
   * 最后活动），否则退 Date.now()。修 e5ad5292「兜底触发时刻当结束时刻」
   * （触发在用户打开会话那秒，时长虚高数小时）。
   */
  private resolveStaleEndedAt(runId: string): number {
    try {
      if (this.messageStore && typeof this.messageStore.getLastMessageAt === 'function') {
        const lastAt = this.messageStore.getLastMessageAt(runId);
        if (typeof lastAt === 'number' && Number.isFinite(lastAt) && lastAt > 0) {
          return lastAt;
        }
      }
    } catch { /* best-effort approximation */ }
    return Date.now();
  }

  /**
   * Clears all in-memory subagent tracking state and removes persisted messages.
   */
  onSessionDeleted(parentSessionId?: string): void {
    if (!parentSessionId) {
      this.subagentSessionKeys.clear();
      this.subagentMessages.clear();
      this.historySnapshotCacheRunIds.clear();
      this.subagentStatus.clear();
      this.subagentToolCallIdToAgentId.clear();
      this.agentIdToToolCallIds.clear();
      this.pendingSpawnInfo.clear();
      return;
    }

    if (typeof this.store.clearChildSessionReference === 'function') {
      this.store.clearChildSessionReference(parentSessionId);
    }
    const runs = this.store.listSubagentRuns(parentSessionId);
    if (runs.length === 0) {
      return;
    }

    for (const run of runs) {
      this.deletedSubagentRunIds.add(run.id);
      this.clearSubagentMemory(run.id);
    }
    if (this.messageStore) {
      this.messageStore.deleteByParentSession(parentSessionId);
    }
    this.store.deleteSubagentRunsByParent(parentSessionId);
  }

  async deleteSubagentRun(parentSessionId: string, runId: string): Promise<boolean> {
    const run = this.store.getSubagentRun(runId);
    if (!run || run.parentSessionId !== parentSessionId) {
      return false;
    }

    this.deletedSubagentRunIds.add(runId);
    const sessionKey = this.subagentSessionKeys.get(runId) || run.sessionKey;
    this.clearSubagentMemory(runId);

    if (this.messageStore) {
      this.messageStore.deleteByRunIds([runId]);
    }
    this.store.deleteSubagentRun(runId);

    if (sessionKey) {
      this.enqueueGatewaySessionDelete(sessionKey);
    }

    return true;
  }

  // ── Public query API ───────────────────────────────────────────────────

  /**
   * Returns persisted subagent runs for a parent session.
   * Merges in-memory status with database records for real-time accuracy.
   * Records stuck in 'running' from a previous app session (no in-memory state)
   * are automatically marked as 'error'.
   */
  listSubagentRuns(parentSessionId: string): Array<{
    id: string;
    agentId: string | null;
    task: string | null;
    label: string | null;
    sessionKey: string | null;
    childCoworkSessionId: string | null;
    status: 'running' | 'done' | 'error';
    createdAt: number;
    endedAt: number | null;
  }> {
    const runs = this.store.listSubagentRuns(parentSessionId);
    return runs.map((run) => {
      const memoryStatus = this.subagentStatus.get(run.id);
      const memorySessionKey = this.subagentSessionKeys.get(run.id);

      // Stale 'running' record from a previous session: no in-memory tracking means
      // it was never committed in this app lifecycle → mark as error and persist.
      if (run.status === 'running' && !memoryStatus && !this.pendingSpawnInfo.has(run.id)) {
        // 【2026-11-18 e5ad5292】endedAt 原来无条件 Date.now()（兜底触发时刻=
        // 用户打开会话那秒，时长虚高数小时）。有持久化消息用最后一条消息
        // 时间；引擎真值随后由 reconcileRunningRunsWithEngine 对账补课
        //（含 error→done 翻案）。
        const endedAt = this.resolveStaleEndedAt(run.id);
        this.store.updateSubagentRunStatus(run.id, 'error', endedAt);
        void this.reconcileRunningRunsWithEngine();
        return {
          id: run.id,
          agentId: run.agentId,
          task: run.task,
          label: run.label,
          sessionKey: memorySessionKey ?? run.sessionKey,
          childCoworkSessionId: run.childCoworkSessionId,
          status: 'error' as const,
          createdAt: run.createdAt,
          endedAt,
        };
      }

      return {
        id: run.id,
        agentId: run.agentId,
        task: run.task,
        label: run.label,
        sessionKey: memorySessionKey ?? run.sessionKey,
        childCoworkSessionId: run.childCoworkSessionId,
        status: memoryStatus ?? run.status,
        createdAt: run.createdAt,
        endedAt: run.endedAt,
      };
    });
  }

  listSubagentRunsByAgent(
    agentId: string,
    limit: number,
    offset: number,
  ): { runs: SubagentRunWithParent[]; hasMore: boolean } {
    const normalizedLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const normalizedOffset = Math.max(0, Math.floor(offset));
    const runs = this.store.listSubagentRunsByAgent(agentId, normalizedLimit, normalizedOffset)
      .map((run) => {
        const memoryStatus = this.subagentStatus.get(run.id);
        const memorySessionKey = this.subagentSessionKeys.get(run.id);
        if (run.status === 'running' && !memoryStatus && !this.pendingSpawnInfo.has(run.id)) {
          // 同 listSubagentRuns 的 stale 兜底：endedAt 用最后消息时间，
          // 落库后触发引擎对账（见那边的注释）。
          const endedAt = this.resolveStaleEndedAt(run.id);
          this.store.updateSubagentRunStatus(run.id, 'error', endedAt);
          void this.reconcileRunningRunsWithEngine();
          return {
            ...run,
            status: 'error' as const,
            sessionKey: memorySessionKey ?? run.sessionKey,
            endedAt,
          };
        }
        return {
          ...run,
          status: memoryStatus ?? run.status,
          sessionKey: memorySessionKey ?? run.sessionKey,
        };
      });
    const total = this.store.countSubagentRunsByAgent(agentId);
    return {
      runs,
      hasMore: normalizedOffset + runs.length < total,
    };
  }

  /**
   * Returns every parent session that still owns an active subagent run.
   * This powers list-level activity indicators without issuing one IPC request
   * per visible parent session.
   */
  listRunningSubagentParentSessionIds(): string[] {
    const parentSessionIds = new Set<string>();
    let shouldReconcile = false;

    for (const run of this.store.listSubagentRunsByStatuses(['running'])) {
      const memoryStatus = this.subagentStatus.get(run.id);
      if (!memoryStatus && !this.pendingSpawnInfo.has(run.id)) {
        const endedAt = this.resolveStaleEndedAt(run.id);
        this.store.updateSubagentRunStatus(run.id, 'error', endedAt);
        shouldReconcile = true;
        continue;
      }
      if ((memoryStatus ?? run.status) === 'running' && run.parentSessionId.trim()) {
        parentSessionIds.add(run.parentSessionId);
      }
    }

    if (shouldReconcile) {
      void this.reconcileRunningRunsWithEngine();
    }
    return Array.from(parentSessionIds);
  }

  /**
   * Fetch conversation history for a subagent session.
   * Tries local cache first, then falls back to gateway RPC.
   * Note: runId parameter is the unique run identifier (toolCallId stored as DB id).
   */
  async getSubTaskHistory(
    parentSessionId: string,
    runId: string,
    sessionKey?: string,
  ): Promise<SubagentCoworkMessage[]> {
    const storedRun = this.store?.getSubagentRun(runId) ?? null;
    const storedRunBelongsToParent = storedRun?.parentSessionId === parentSessionId;
    const persistedSessionKey = storedRunBelongsToParent ? storedRun?.sessionKey : null;
    const resolvedStatus = this.subagentStatus.get(runId) ?? storedRun?.status;
    const key = sessionKey || this.subagentSessionKeys.get(runId) || persistedSessionKey || '';

    if (!key) {
      console.log('[SubagentTracker] getSubTaskHistory: no session key for runId:', runId, 'parentSession:', parentSessionId, 'status:', resolvedStatus ?? 'unknown');
      return [];
    }

    if (sessionKey && !this.subagentSessionKeys.has(runId)) {
      this.subagentSessionKeys.set(runId, sessionKey);
    }

    // 1. Try locally collected messages (only serve cache if subagent is done/error)
    const local = this.subagentMessages.get(runId);
    if (local && local.length > 0 && (resolvedStatus === 'done' || resolvedStatus === 'error')) {
      return local;
    }

    // 2. Try persisted messages from local database
    const persisted = this.loadPersistedMessages(runId);
    if (persisted) return persisted;

    console.log('[SubagentTracker] getSubTaskHistory: fetching history for runId:', runId, 'key:', key);
    return this.fetchSubagentHistory(key, runId);
  }

  // ── Private helpers ────────────────────────────────────────────────────

  /**
   * Shared logic for onSpawnResult and onBackfillResult.
   * Inserts the DB record (if not already done) with the correct status.
   */
  private commitSpawnResult(toolCallId: string, parsed: Record<string, unknown>): void {
    if (this.deletedSubagentRunIds.has(toolCallId)) return;
    if (!this.store) return;
    const childSessionKey = typeof parsed?.childSessionKey === 'string' ? parsed.childSessionKey : '';
    const isAccepted = parsed?.status === 'accepted' && Boolean(childSessionKey);
    const isError = !isAccepted;
    const status: SubagentChildSessionCandidateParams['status'] = isError ? 'error' : 'running';

    // 2026-11-26 三个测试方诊断包（c18c59af/a061a295/f56b5b95）：模型首次
    // sessions_spawn 会把会话工作目录填进 cwd，被引擎 agent workspace 白名单拒
    // （status=forbidden，子会话从未创建）；模型随即省略 cwd 重试同名 spawn 即
    // 成功。这条 0s 假失败行（session_key 为空）留在面板上就是「子 agent 一执行
    // 第一次就报错」的观感来源——子代理没启动，谈不上执行失败。窄判据只匹配
    // 该 cwd 越界文案：撤掉占位行、不入 error 终态；模型重试的新 toolCallId 会
    // 插新占位行。主会话 tool_result 仍完整显示 forbidden 原因，无信息损失。
    // 其它 forbidden（如缺 agentId）不走此分支，保持原 error 语义。
    //
    // 2026-11-26 17:07 本地复现（会话 df1ef63b）同族第二洞：模型把中文请求原样
    // 填进 taskName，被引擎格式校验拒（status=error，文案 Invalid taskName …
    // [a-z][a-z0-9_-]*），自纠成英文标识符重试即成功。与 cwd 越界同为「spawn
    // 参数被拒 + 子会话从未创建 + 模型自纠」，一并纳入撤行。
    //
    // 2026-11-27 诊断包「权证信息采集-子智能体失败」（会话 e3c8ac06）同族第三洞：
    // 模型一口气连发 7 个 spawn，第 6、7 个撞并发闸（status=forbidden，文案
    // sessions_spawn has reached max active children … 5/5）。同样子会话从未创建
    // （session_key 为空），模型随后（本例在 yield 唤醒轮里）重派即成功。这两条
    // 0s 假失败行一直挂在面板上，而真正跑完的重派行又因唤醒轮事件不广播而
    // 不入账——用户看到的就是「job-006/007 失败」，实际引擎台账 7 条全 succeeded。
    // 文案只锚稳定片段，不随并发上限数值（5/5）与配置键名变化。
    const spawnRejectError = typeof parsed?.error === 'string' ? parsed.error : '';
    const isRejectedSpawnCall = !isAccepted
      && (
        spawnRejectError.includes('outside configured agent workspaces')
        || spawnRejectError.startsWith('Invalid taskName')
        || spawnRejectError.includes('has reached max active children')
      );
    if (isRejectedSpawnCall) {
      console.log(
        '[SubagentTracker] spawn call rejected before child start; dropping placeholder row (model retries with fixed args):',
        toolCallId,
        spawnRejectError.slice(0, 120),
      );
      // 父会话 id 要在下面清内存 / 删行**之前**取：存量内层行的清理要按它扫。
      const rejectedParentSessionId = this.pendingSpawnInfo.get(toolCallId)?.parentSessionId
        ?? (typeof this.store.getSubagentRun === 'function'
          ? this.store.getSubagentRun(toolCallId)?.parentSessionId
          : undefined)
        ?? '';
      this.deletedSubagentRunIds.add(toolCallId);
      this.clearSubagentMemory(toolCallId);
      this.messageStore?.deleteByRunIds([toolCallId]);
      try {
        this.store.deleteSubagentRun(toolCallId);
      } catch (error) {
        console.warn('[SubagentTracker] failed to drop rejected-spawn placeholder row:', toolCallId, error);
      }
      this.dropLegacyInnerRowsForRejectedWrappedSpawn(toolCallId, rejectedParentSessionId);
      return;
    }

    // 【2026-11-27 会话 e3c8ac06】同一个子会话已入账则不重复插行。
    //
    // 同一次 spawn 在不同通道里带不同 id：实时事件流登记的是内层
    // `tool_search_code:<外层id>:sessions_spawn:<n>`，历史重放带的是外层
    // `chatcmpl-tool-…`。子会话键（childSessionKey）才是「同一次 spawn」的身份。
    // 升级后重放老会话时，首轮那些**成功**的 spawn 库里已有内层行（带
    // sessionKey），若再按外层 id 插一行，面板上每个任务就变成两条。
    //
    // 必须放在「把 sessionKey 写进内存」**之前**：写了之后
    // resolveRunIdByChildSessionKey 会先命中内存里的本 id 自己。实时路径的
    // sessionKey 是刚生成的 uuid、查不到别的行，自然落到下面的正常入账。
    if (childSessionKey && isAccepted) {
      const existingRunId = this.resolveRunIdByChildSessionKey(childSessionKey);
      const existingByKey = existingRunId && existingRunId !== toolCallId
        && typeof this.store.getSubagentRun === 'function'
        ? this.store.getSubagentRun(existingRunId)
        : null;
      // 只认同父会话下的行：跨会话的 sessionKey 理论上不会撞（含 uuid），
      // 真撞上了也各记各的，绝不把别的会话的任务并到这边。
      if (existingByKey && existingByKey.parentSessionId === this.pendingSpawnInfo.get(toolCallId)?.parentSessionId) {
        // 把内存映射指到既有行，后续按 childSessionKey 来的终态事件 / 引擎对账
        // 才命中它；既有行的状态是它的正确账目，不碰。
        this.subagentSessionKeys.set(existingByKey.id, childSessionKey);
        if (!this.subagentStatus.has(existingByKey.id)) {
          this.subagentStatus.set(existingByKey.id, existingByKey.status);
        }
        // 本 id 不入账：撤掉 registerPendingSpawn 刚插的占位行。不进拉黑名单
        // （拉黑会吞掉后续同 id 的事件）。
        this.clearSubagentMemory(toolCallId);
        try {
          this.store.deleteSubagentRun(toolCallId);
        } catch (error) {
          console.warn('[SubagentTracker] failed to drop duplicate spawn placeholder row:', toolCallId, error);
        }
        console.log(
          '[SubagentTracker] spawn already tracked under another tool call id; skipping duplicate row:',
          `${toolCallId} -> ${existingByKey.id}`,
        );
        return;
      }
    }

    // Store session key in memory
    const hadSessionKey = this.subagentSessionKeys.has(toolCallId);
    if (childSessionKey) {
      this.subagentSessionKeys.set(toolCallId, childSessionKey);
    }

    // If already committed (e.g., onSpawnResult fired then backfill also fires), just update
    if (this.subagentStatus.has(toolCallId)) {
      // Update session key in DB if newly discovered
      if (childSessionKey && !hadSessionKey) {
        this.store.updateSubagentRunSessionKey(toolCallId, childSessionKey);
      }
      if (isError && this.subagentStatus.get(toolCallId) !== 'error') {
        this.subagentStatus.set(toolCallId, 'error');
        this.store.updateSubagentRunStatus(toolCallId, 'error', Date.now());
      }
      return;
    }

    const existingRun = typeof this.store.getSubagentRun === 'function'
      ? this.store.getSubagentRun(toolCallId)
      : null;
    if (existingRun) {
      const nextStatus = isError && existingRun.status !== 'done' ? 'error' : existingRun.status;
      this.subagentStatus.set(toolCallId, nextStatus);
      if (nextStatus !== existingRun.status) {
        this.store.updateSubagentRunStatus(toolCallId, nextStatus, Date.now());
      }
      if (childSessionKey && existingRun.sessionKey !== childSessionKey) {
        this.store.updateSubagentRunSessionKey(toolCallId, childSessionKey);
      }
      const candidate = {
        runId: toolCallId,
        parentSessionId: existingRun.parentSessionId,
        childSessionKey,
        agentId: existingRun.agentId || this.resolveSpawnAgentId({}, childSessionKey, toolCallId),
        task: existingRun.task,
        label: existingRun.label,
        status: nextStatus,
        createdAt: existingRun.createdAt,
      };
      const shouldMaterialize = !isError
        && Boolean(childSessionKey)
        && (this.shouldMaterializeChildSession?.(candidate) ?? true);
      if (shouldMaterialize) {
        const childCoworkSessionId = existingRun.childCoworkSessionId || crypto.randomUUID();
        if (!existingRun.childCoworkSessionId && typeof this.store.updateSubagentRunChildSession === 'function') {
          this.store.updateSubagentRunChildSession(toolCallId, childCoworkSessionId);
        }
        this.materializeChildSession({
          ...candidate,
          childCoworkSessionId,
        });
      }
      // 占位行路径的登记清理（原只有首次插入分支删它，残留会压制
      // stale-running 兜底整个生命周期）。
      this.pendingSpawnInfo.delete(toolCallId);
      return;
    }

    // First time: insert the DB record
    this.subagentStatus.set(toolCallId, status);
    const pending = this.pendingSpawnInfo.get(toolCallId);
    if (pending) {
      const displayLabel = pending.label ?? resolveSpawnDisplayLabel(parsed);
      const candidate = {
        runId: toolCallId,
        parentSessionId: pending.parentSessionId,
        childSessionKey,
        agentId: pending.agentId,
        task: pending.task,
        label: displayLabel,
        status,
        createdAt: pending.createdAt,
      };
      const shouldMaterialize = !isError
        && Boolean(childSessionKey)
        && (this.shouldMaterializeChildSession?.(candidate) ?? true);
      const childCoworkSessionId = shouldMaterialize ? crypto.randomUUID() : null;
      this.store.insertSubagentRun({
        id: toolCallId,
        parentSessionId: pending.parentSessionId,
        sessionKey: childSessionKey || null,
        childCoworkSessionId,
        agentId: pending.agentId,
        task: pending.task,
        label: displayLabel,
        status,
        createdAt: pending.createdAt,
        endedAt: isError ? Date.now() : null,
      });
      if (shouldMaterialize && childCoworkSessionId) {
        this.materializeChildSession({
          ...candidate,
          childCoworkSessionId,
        });
      }
      this.pendingSpawnInfo.delete(toolCallId);
      console.log('[SubagentTracker] committed spawn result:', toolCallId, status,
        isError ? parsed.error : '');
    }
  }

  /**
   * 【2026-11-27 会话 e3c8ac06】清掉被拒包装 spawn 的**存量内层假失败行**。
   *
   * 同一次 spawn 在库里有两种 id：实时事件流登记的是内层 id
   * `tool_search_code:<外层id>:sessions_spawn:<n>`；历史重放带的是外层 id
   * `chatcmpl-tool-…`。撤行分支按外层 id 清，清不到改动前已经按内层 id 落库的
   * 那条 error 行——用户机面板上的「失败」正是这两条存量。
   *
   * 判据收得很窄，只认「子会话从未创建」的行：
   *  - 同一父会话（listSubagentRuns 已按 parent 过滤）；
   *  - id 以 `tool_search_code:<外层id>:` 开头（引擎生成的确定性结构，非模糊匹配）；
   *  - status=error 且 sessionKey 为空。
   * 带 sessionKey 的行说明子会话真建过，绝不碰。不把这些内层 id 加进
   * deletedSubagentRunIds——那是实时事件的拉黑名单，内层 id 不该被永久拉黑。
   * 外层 id 自己带 `tool_search_code:` 前缀（实时路径）时不扫，省一次全表读。
   */
  private dropLegacyInnerRowsForRejectedWrappedSpawn(
    outerToolCallId: string,
    parentSessionId: string,
  ): void {
    if (!this.store || !parentSessionId) return;
    if (outerToolCallId.includes(':')) return;
    if (typeof this.store.listSubagentRuns !== 'function'
      || typeof this.store.deleteSubagentRun !== 'function') {
      return;
    }
    const innerPrefix = `tool_search_code:${outerToolCallId}:`;
    let rows: SubagentRun[] | undefined;
    try {
      rows = this.store.listSubagentRuns(parentSessionId);
    } catch {
      return;
    }
    for (const row of rows ?? []) {
      const sessionKey = row.sessionKey || this.subagentSessionKeys.get(row.id);
      if (!row.id.startsWith(innerPrefix)) continue;
      if (row.status !== 'error' || sessionKey) continue;
      this.clearSubagentMemory(row.id);
      this.messageStore?.deleteByRunIds([row.id]);
      try {
        this.store.deleteSubagentRun(row.id);
        console.log(
          '[SubagentTracker] dropped legacy inner placeholder row of a rejected wrapped spawn:',
          row.id,
        );
      } catch (error) {
        console.warn('[SubagentTracker] failed to drop legacy inner placeholder row:', row.id, error);
      }
    }
  }

  private clearSubagentMemory(runId: string): void {
    const agentId = this.subagentToolCallIdToAgentId.get(runId);
    this.subagentSessionKeys.delete(runId);
    this.subagentMessages.delete(runId);
    this.historySnapshotCacheRunIds.delete(runId);
    this.subagentStatus.delete(runId);
    this.subagentToolCallIdToAgentId.delete(runId);
    this.pendingSpawnInfo.delete(runId);

    if (agentId) {
      const toolCallIds = this.agentIdToToolCallIds.get(agentId);
      toolCallIds?.delete(runId);
      if (toolCallIds?.size === 0) {
        this.agentIdToToolCallIds.delete(agentId);
      }
    }
  }

  private materializeChildSession(params: SubagentChildSessionMaterializeParams): void {
    try {
      console.log(
        '[SubagentTracker] materialize child session:',
        `runId=${params.runId}`,
        `agentId=${params.agentId}`,
        `childCoworkSessionId=${params.childCoworkSessionId}`,
        `childSessionKey=${params.childSessionKey}`,
        `status=${params.status}`,
      );
      this.onChildSessionMaterialized?.(params);
    } catch (error) {
      console.warn('[SubagentTracker] failed to materialize child session:', error);
    }
  }

  private logTerminalState(
    reason: string,
    runId: string,
    status: 'done' | 'error',
  ): void {
    const run = typeof this.store?.getSubagentRun === 'function'
      ? this.store.getSubagentRun(runId)
      : null;
    console.log(
      '[SubagentTracker] terminal state:',
      `reason=${reason}`,
      `runId=${runId}`,
      `status=${status}`,
      `memoryStatus=${this.subagentStatus.get(runId) ?? 'none'}`,
      `dbStatus=${run?.status ?? 'none'}`,
      `childCoworkSessionId=${run?.childCoworkSessionId ?? 'none'}`,
      `sessionKey=${this.subagentSessionKeys.get(runId) ?? run?.sessionKey ?? 'none'}`,
    );
  }

  private resolveSpawnAgentId(
    args: Record<string, unknown>,
    childSessionKey: string,
    fallback: string,
  ): string {
    if (typeof args?.agentId === 'string' && args.agentId.trim()) {
      return args.agentId.trim();
    }
    // 与 sessionMaterializer.shouldMaterialize 共用同一个解析口径，别再各写一份正则：
    // 写死 `:subagent:` 会让 `agent:main:dashboard:<id>` 这类 key 解析失败（见 sessionKeys.ts）。
    const parsedAgentId = parseAgentIdFromSubagentSessionKey(childSessionKey);
    if (parsedAgentId) {
      return parsedAgentId;
    }
    if (typeof args?.taskName === 'string' && args.taskName.trim()) {
      return args.taskName.trim();
    }
    if (typeof args?.label === 'string' && args.label.trim()) {
      return args.label.trim();
    }
    return fallback;
  }

  private registerPendingSpawn(
    toolCallId: string,
    args: Record<string, unknown>,
    parentSessionId: string,
    agentId: string,
    createdAt: number,
  ): void {
    if (!this.subagentMessages.has(toolCallId)) {
      this.subagentMessages.set(toolCallId, []);
    }
    this.subagentToolCallIdToAgentId.set(toolCallId, agentId);

    let toolCallIds = this.agentIdToToolCallIds.get(agentId);
    if (!toolCallIds) {
      toolCallIds = new Set();
      this.agentIdToToolCallIds.set(agentId, toolCallIds);
    }
    toolCallIds.add(toolCallId);

    const task = typeof args?.task === 'string' ? args.task : '';
    const label = resolveSpawnDisplayLabel(args);
    this.pendingSpawnInfo.set(toolCallId, {
      agentId,
      task: task || null,
      label,
      parentSessionId,
      createdAt,
    });

    // 占位行（见 onToolStart 注释）：spawn 一开始就可见。已有行不覆盖
    //（INSERT OR REPLACE 会把已补齐 sessionKey/childCoworkSessionId 的行打回
    // 占位形态）；store 为 null 的降级构造（adapter 无 runStore 时）跳过。
    // getSubagentRun 与 commitSpawnResult 同款可选守卫——测试与降级路径的
    // 部分 store 面可能缺这个方法。
    if (this.store && typeof this.store.getSubagentRun === 'function') {
      try {
        if (!this.store.getSubagentRun(toolCallId)) {
          this.store.insertSubagentRun({
            id: toolCallId,
            parentSessionId,
            sessionKey: null,
            childCoworkSessionId: null,
            agentId,
            task: task || null,
            label,
            status: 'running',
            createdAt,
          });
          console.log(
            '[SubagentTracker] inserted placeholder run:',
            `runId=${toolCallId}`,
            `agentId=${agentId}`,
            `parentSessionId=${parentSessionId}`,
          );
        }
      } catch (error) {
        console.warn('[SubagentTracker] failed to insert placeholder run:', toolCallId, error);
      }
    }
  }

  private enqueueGatewaySessionDelete(sessionKey: string): void {
    if (
      this.gatewaySessionDeleteQueue.has(sessionKey)
      || this.gatewaySessionDeleteInFlight.has(sessionKey)
      || this.gatewaySessionDeleteRetryTimers.has(sessionKey)
    ) {
      return;
    }

    this.gatewaySessionDeleteQueue.set(sessionKey, { sessionKey, attempt: 1 });
    this.processGatewaySessionDeleteQueue();
  }

  private processGatewaySessionDeleteQueue(): void {
    while (
      this.gatewaySessionDeleteInFlight.size < GATEWAY_SESSION_DELETE_CONCURRENCY
      && this.gatewaySessionDeleteQueue.size > 0
    ) {
      const task = this.gatewaySessionDeleteQueue.values().next().value as GatewaySessionDeleteTask | undefined;
      if (!task) return;
      this.gatewaySessionDeleteQueue.delete(task.sessionKey);
      this.gatewaySessionDeleteInFlight.add(task.sessionKey);
      void this.runGatewaySessionDeleteTask(task);
    }
  }

  private async runGatewaySessionDeleteTask(task: GatewaySessionDeleteTask): Promise<void> {
    try {
      const deleted = await this.deleteGatewaySession(task.sessionKey);
      if (!deleted) {
        this.scheduleGatewaySessionDeleteRetry(task);
      }
    } finally {
      this.gatewaySessionDeleteInFlight.delete(task.sessionKey);
      this.processGatewaySessionDeleteQueue();
    }
  }

  private scheduleGatewaySessionDeleteRetry(task: GatewaySessionDeleteTask): void {
    if (task.attempt >= GATEWAY_SESSION_DELETE_MAX_ATTEMPTS) {
      console.warn('[SubagentTracker] gateway subagent session cleanup reached the retry limit');
      return;
    }

    const delayMs = Math.min(
      GATEWAY_SESSION_DELETE_BASE_DELAY_MS * (2 ** (task.attempt - 1)),
      GATEWAY_SESSION_DELETE_MAX_DELAY_MS,
    );
    const timer = setTimeout(() => {
      this.gatewaySessionDeleteRetryTimers.delete(task.sessionKey);
      this.gatewaySessionDeleteQueue.set(task.sessionKey, {
        sessionKey: task.sessionKey,
        attempt: task.attempt + 1,
      });
      this.processGatewaySessionDeleteQueue();
    }, delayMs);
    this.gatewaySessionDeleteRetryTimers.set(task.sessionKey, timer);
    console.warn('[SubagentTracker] gateway subagent session cleanup failed, retrying later');
  }

  private async deleteGatewaySession(sessionKey: string): Promise<boolean> {
    const client = this.getGatewayClient();
    if (!client) return false;

    try {
      await client.request('sessions.delete', {
        key: sessionKey,
        deleteTranscript: true,
      }, { timeoutMs: 5_000 });
      return true;
    } catch (error) {
      console.warn('[SubagentTracker] Failed to delete gateway subagent session:', error);
      return false;
    }
  }

  private resolveEncryptedSkillDirNames(): ReadonlySet<string> {
    if (!this.getEncryptedSkillDirNames) return new Set<string>();
    try {
      return this.getEncryptedSkillDirNames();
    } catch {
      return new Set<string>();
    }
  }

  private async fetchSubagentHistory(
    sessionKey: string,
    runId: string,
  ): Promise<SubagentCoworkMessage[]> {
    const client = this.getGatewayClient();
    if (!client) return [];
    try {
      const history = await client.request<{ messages?: unknown[] }>('chat.history', {
        sessionKey,
        limit: 100,
        maxChars: CHAT_HISTORY_TEXT_MAX_CHARS,
      }, { timeoutMs: 10_000 });

      if (!Array.isArray(history?.messages) || history.messages.length === 0) {
        console.log('[SubagentTracker] fetchSubagentHistory: no messages returned for key:', sessionKey);
        return [];
      }

      console.log('[SubagentTracker] fetchSubagentHistory: got', history.messages.length, 'raw messages for key:', sessionKey);

      const messages = parseSubagentGatewayHistoryMessages(history.messages, {
        encryptedSkillDirNames: this.resolveEncryptedSkillDirNames(),
      });

      // Cache locally
      this.subagentMessages.set(runId, messages);
      this.historySnapshotCacheRunIds.add(runId);

      // Only persist to database if the subagent is confirmed done/error.
      // If still running, the history may be incomplete — persist later when
      // done is confirmed via announce/resume/read events.
      const currentStatus = this.subagentStatus.get(runId)
        || this.store.getRunStatus(runId);
      if (currentStatus === 'done' || currentStatus === 'error') {
        this.persistMessages(runId, messages);
      }

      console.log('[SubagentTracker] fetchSubagentHistory: extracted', messages.length, 'display messages for runId:', runId);
      return messages;
    } catch (error) {
      console.warn('[SubagentTracker] Failed to fetch subagent history:', error);
      return [];
    }
  }

  /**
   * Load messages from the persisted subagent_messages table.
   * Returns null if no persisted messages are found.
   */
  private loadPersistedMessages(runId: string): SubagentCoworkMessage[] | null {
    if (!this.messageStore) return null;
    if (!this.store) return null;
    if (!this.store.isMessagesPersisted(runId)) return null;

    const rows = this.messageStore.getMessages(runId);
    if (rows.length === 0) return null;

    const messages: SubagentCoworkMessage[] = rows.map((row) => {
      const metadata = row.metadata ? JSON.parse(row.metadata) as Record<string, unknown> : undefined;
      const isErrorLikeMessage = row.type === 'system'
        || metadata?.isError === true
        || typeof metadata?.error === 'string';
      return {
        id: row.id,
        type: row.type as SubagentCoworkMessage['type'],
        content: isErrorLikeMessage ? sanitizeUserVisibleBrandText(row.content) : row.content,
        timestamp: row.createdAt,
        metadata: metadata && typeof metadata.error === 'string'
          ? { ...metadata, error: sanitizeUserVisibleBrandText(metadata.error) }
          : metadata,
      };
    });

    // Populate in-memory cache so subsequent reads skip the DB
    this.subagentMessages.set(runId, messages);
    return messages;
  }

  /**
   * Persist fetched messages to local database for instant future reads.
   */
  private persistMessages(runId: string, messages: SubagentCoworkMessage[]): void {
    if (!this.messageStore) return;
    if (messages.length === 0) return;
    if (this.store.isMessagesPersisted(runId)) return;

    try {
      this.messageStore.insertMessages(runId, messages.map((msg, idx) => ({
        id: msg.id,
        type: msg.type,
        content: msg.content,
        metadata: msg.metadata ?? null,
        timestamp: msg.timestamp,
        sequence: idx + 1,
      })));
      this.store.markMessagesPersisted(runId);
      console.log('[SubagentTracker] persisted', messages.length, 'messages for runId:', runId);
    } catch (error) {
      console.warn('[SubagentTracker] Failed to persist messages for runId:', runId, error);
    }
  }

  /**
   * When a subagent is confirmed done, clear stale in-memory cache so that the
   * next getSubTaskHistory call fetches fresh complete data from the gateway.
   * We do NOT persist the cached messages here because they may have been fetched
   * while the subagent was still running (incomplete). Persistence will happen
   * on the next getSubTaskHistory call which will see status=done and persist.
   *
   * 2026-11-24 会话 28dac134（子代理卡片永远看不到终稿）：终态确认时缓存常是
   * 运行中途拉取的半截历史快照（本例 10:59:07 拉的 20 条，子代理终稿 10:59:29
   * 才产出）。旧实现违背上面 docstring，把快照当场持久化并 markMessagesPersisted
   * —— 此后 getSubTaskHistory 的缓存与 DB 两条腿都只回这批旧数据，终稿永远进
   * 不了卡片。现按 docstring 原意：快照缓存只清不落库；活事件收集的缓存（引擎
   * 历史里没有的行，如客户端自产的错误消息）维持落库语义。
   */
  private tryPersistCachedMessages(runId: string): void {
    const cachedMessages = this.subagentMessages.get(runId);
    const isHistorySnapshot = this.historySnapshotCacheRunIds.has(runId);
    if (cachedMessages && cachedMessages.length > 0 && !isHistorySnapshot) {
      const currentStatus = this.subagentStatus.get(runId) || this.store.getRunStatus(runId);
      if (currentStatus === 'done' || currentStatus === 'error') {
        this.persistMessages(runId, cachedMessages);
        return;
      }
    }

    // Clear potentially stale/incomplete cached messages
    this.subagentMessages.delete(runId);
    this.historySnapshotCacheRunIds.delete(runId);
  }
}
