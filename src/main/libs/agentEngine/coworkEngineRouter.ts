import { EventEmitter } from 'events';

import type { OpenClawSessionPatch } from '../../../common/openclawSession';
import type {
  CoworkBtwAbortResponse,
  CoworkBtwSubmitResponse,
} from '../../../shared/cowork/btw';
import type { CoworkGoal } from '../../../shared/cowork/goal';
import type { CoworkSteerResponse } from '../../../shared/cowork/steer';
import type {
  CoworkAgentEngine,
  CoworkContextUsage,
  CoworkContinueOptions,
  CoworkForkCompactionSummary,
  CoworkRuntime,
  CoworkRuntimeEvents,
  CoworkSessionPatchResult,
  CoworkStartOptions,
  PermissionResult,
} from './types';
import { ENGINE_SWITCHED_CODE } from './types';

type RouterDeps = {
  getCurrentEngine: () => CoworkAgentEngine;
  openclawRuntime: CoworkRuntime;
};

export class CoworkEngineRouter extends EventEmitter implements CoworkRuntime {
  private readonly getCurrentEngine: () => CoworkAgentEngine;
  private readonly runtime: CoworkRuntime;
  private readonly sessionEngine = new Map<string, CoworkAgentEngine>();
  private readonly requestEngine = new Map<string, CoworkAgentEngine>();
  private readonly requestSession = new Map<string, string>();
  private currentEngine: CoworkAgentEngine;

  constructor(deps: RouterDeps) {
    super();
    this.getCurrentEngine = deps.getCurrentEngine;
    this.runtime = deps.openclawRuntime;
    this.currentEngine = this.safeResolveEngine();

    this.bindRuntimeEvents('openclaw', deps.openclawRuntime);
  }

  override on<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this {
    return super.on(event, listener);
  }

  override off<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this {
    return super.off(event, listener);
  }

  async startSession(sessionId: string, prompt: string, options: CoworkStartOptions = {}): Promise<void> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    try {
      await this.runtime.startSession(sessionId, prompt, options);
    } catch (error) {
      this.sessionEngine.delete(sessionId);
      this.clearRequestEngineBySession(sessionId);
      throw error;
    }
  }

  async continueSession(sessionId: string, prompt: string, options: CoworkContinueOptions = {}): Promise<void> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    try {
      await this.runtime.continueSession(sessionId, prompt, options);
    } catch (error) {
      this.sessionEngine.delete(sessionId);
      this.clearRequestEngineBySession(sessionId);
      throw error;
    }
  }

  async submitSteer(sessionId: string, text: string, clientSteerId: string): Promise<CoworkSteerResponse> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.submitSteer) {
      throw new Error(`Steer is not supported by engine: ${engine}`);
    }
    return this.runtime.submitSteer(sessionId, text, clientSteerId);
  }

  async submitBtw(sessionId: string, question: string, runId: string): Promise<CoworkBtwSubmitResponse> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.submitBtw) {
      throw new Error(`BTW side questions are not supported by engine: ${engine}`);
    }
    return this.runtime.submitBtw(sessionId, question, runId);
  }

  async abortBtw(sessionId: string, runId: string): Promise<CoworkBtwAbortResponse> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.abortBtw) {
      throw new Error(`Stopping BTW side questions is not supported by engine: ${engine}`);
    }
    return this.runtime.abortBtw(sessionId, runId);
  }

  async runGoalCommand(sessionId: string, command: string): Promise<CoworkGoal | null> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.runGoalCommand) {
      throw new Error(`Goal commands are not supported by engine: ${engine}`);
    }
    return this.runtime.runGoalCommand(sessionId, command);
  }

  async patchSession(sessionId: string, patch: OpenClawSessionPatch): Promise<CoworkSessionPatchResult | void> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.patchSession) {
      throw new Error(`Session patch is not supported by engine: ${engine}`);
    }
    return this.runtime.patchSession(sessionId, patch);
  }

  async getContextUsage(sessionId: string): Promise<CoworkContextUsage | null> {
    if (!this.runtime.getContextUsage) {
      return null;
    }
    return this.runtime.getContextUsage(sessionId);
  }

  async compactContext(sessionId: string): Promise<{ compacted: boolean; reason?: string; usage?: CoworkContextUsage | null }> {
    const engine = this.safeResolveEngine();
    this.sessionEngine.set(sessionId, engine);
    if (!this.runtime.compactContext) {
      throw new Error(`Context compaction is not supported by engine: ${engine}`);
    }
    return this.runtime.compactContext(sessionId);
  }

  async getForkCompactionSummary(sessionId: string, beforeCreatedAt?: number): Promise<CoworkForkCompactionSummary | null> {
    if (!this.runtime.getForkCompactionSummary) {
      return null;
    }
    return this.runtime.getForkCompactionSummary(sessionId, beforeCreatedAt);
  }

  stopSession(sessionId: string): void {
    this.runtime.stopSession(sessionId);
    this.sessionEngine.delete(sessionId);
    this.clearRequestEngineBySession(sessionId);
  }

  /**
   * 交接换绑专用（超限卡片「新建对话」）—— 见 CoworkRuntime 上的同名声明。
   *
   * 与 stopSession 的差别只在「本地已经没有活跃 turn、引擎那一轮却还在跑」时也按
   * sessionKey 停：换绑只改「以后往哪写」，拦不住一个已经启动的 run，那一轮跑完会把
   * 结果又落回源会话（2026-10-15 用户实证：点了「新建对话」，老的又执行了一次）。
   */
  stopSessionForScheduledTaskHandoff(sessionId: string): void {
    const handoff = this.runtime.stopSessionForScheduledTaskHandoff;
    if (typeof handoff === 'function') {
      handoff.call(this.runtime, sessionId);
    } else {
      // 运行时没实现这条时退回通用停止 —— 交接路径不该整个失效，至多是停不掉上面那种
      // 「本地已结算、引擎还在跑」的轮次。
      this.runtime.stopSession(sessionId);
    }
    this.sessionEngine.delete(sessionId);
    this.clearRequestEngineBySession(sessionId);
  }

  stopAllSessions(): void {
    this.runtime.stopAllSessions();
    this.sessionEngine.clear();
    this.requestEngine.clear();
    this.requestSession.clear();
  }

  respondToPermission(requestId: string, result: PermissionResult): void | Promise<void> {
    const engine = this.requestEngine.get(requestId);
    const clearRequestRouting = () => {
      if (result.behavior === 'allow' || result.behavior === 'deny') {
        this.requestEngine.delete(requestId);
        this.requestSession.delete(requestId);
      }
    };
    if (engine) {
      const response = this.runtime.respondToPermission(requestId, result);
      if (response) {
        return response.then(clearRequestRouting);
      }
      clearRequestRouting();
      return;
    }

    return this.runtime.respondToPermission(requestId, result);
  }

  isSessionActive(sessionId: string): boolean {
    return this.runtime.isSessionActive(sessionId);
  }

  getActiveSessionIds(): string[] {
    return Array.from(this.sessionEngine.keys())
      .filter((sessionId) => this.runtime.isSessionActive(sessionId));
  }

  getSessionConfirmationMode(sessionId: string): 'modal' | 'text' | null {
    return this.runtime.getSessionConfirmationMode(sessionId);
  }

  async deleteSubagentSession(parentSessionId: string, runId: string): Promise<boolean> {
    if (!this.runtime.deleteSubagentSession) {
      return false;
    }
    return this.runtime.deleteSubagentSession(parentSessionId, runId);
  }

  onSessionDeleted(sessionId: string): void {
    this.sessionEngine.delete(sessionId);
    this.clearRequestEngineBySession(sessionId);
    this.runtime.onSessionDeleted?.(sessionId);
  }

  handleEngineConfigChanged(nextEngine: CoworkAgentEngine): void {
    if (nextEngine === this.currentEngine) {
      return;
    }

    this.currentEngine = nextEngine;
    const activeSessionIds = Array.from(this.sessionEngine.keys())
      .filter((sessionId) => this.runtime.isSessionActive(sessionId));
    this.stopAllSessions();

    activeSessionIds.forEach((sessionId) => {
      this.emitErrorSafe(sessionId, ENGINE_SWITCHED_CODE);
    });
  }

  /**
   * 2026-11-17 治本：router 是事件**转发层**（管道），但 `'error'` 是 EventEmitter
   * 的特殊事件——无监听者时 emit 直接抛 ERR_UNHANDLED_ERROR。启动第二趟
   * interrupted-run reconcile（main.ts initApp，早于 bindCoworkRuntimeForwarder
   * 200 多行）现场：adapter surfaceCronRunInterruptedNotice → runtime emit
   * 'error' → 本类转发 this.emit('error') → 无监听者 → 异常穿出 initApp，
   * createWindow 永不执行，进程 code 0 退出（复现两次：11:40 会话 e6cc2599）。
   *
   * 契约：转发层的职责是把事件搬到上层，「上层暂时没接」不该让管道炸——
   * 尤其 router 的监听者注册时机（main.ts bindCoworkRuntimeForwarder）天然晚于
   * 启动预读。无监听者时降级为 warn 日志（事件内容不丢，可事后排查），有
   * 监听者时行为不变。**不要**用 removeListener 探测后硬 emit——那会在并发
   * 注册窗口期产生竞态；try/catch 是唯一无竞态的形态。
   */
  private emitErrorSafe(sessionId: string, error: unknown): void {
    try {
      this.emit('error', sessionId, error);
    } catch (err) {
      console.warn(
        '[CoworkEngineRouter] error event dropped (no listener yet — startup preload or forwarder not bound):',
        `session=${sessionId}`,
        err instanceof Error ? err.message : err,
        `original=${String(error).slice(0, 200)}`,
      );
    }
  }

  private bindRuntimeEvents(engine: CoworkAgentEngine, runtime: CoworkRuntime): void {
    runtime.on('activity', (event) => {
      this.sessionEngine.set(event.sessionId, engine);
      this.emit('activity', event);
    });

    runtime.on('message', (sessionId, message, beforeMessageId) => {
      this.sessionEngine.set(sessionId, engine);
      this.emit('message', sessionId, message, beforeMessageId);
    });

    runtime.on('messageUpdate', (sessionId, messageId, content, metadata) => {
      this.sessionEngine.set(sessionId, engine);
      this.emit('messageUpdate', sessionId, messageId, content, metadata);
    });

    runtime.on('sessionStatus', (sessionId, status, inputLocked) => {
      if (status === 'running') {
        this.sessionEngine.set(sessionId, engine);
      }
      this.emit('sessionStatus', sessionId, status, inputLocked);
    });

    runtime.on('btwResult', (sessionId, result) => {
      this.sessionEngine.set(sessionId, engine);
      this.emit('btwResult', sessionId, result);
    });

    runtime.on('contextUsageUpdate', (sessionId, usage) => {
      this.sessionEngine.set(sessionId, engine);
      this.emit('contextUsageUpdate', sessionId, usage);
    });

    runtime.on('contextMaintenance', (sessionId, active) => {
      this.sessionEngine.set(sessionId, engine);
      this.emit('contextMaintenance', sessionId, active);
    });

    runtime.on('permissionRequest', (sessionId, request) => {
      this.sessionEngine.set(sessionId, engine);
      this.requestEngine.set(request.requestId, engine);
      this.requestSession.set(request.requestId, sessionId);
      this.emit('permissionRequest', sessionId, request);
    });

    runtime.on('permissionResolved', (sessionId, requestId) => {
      this.requestEngine.delete(requestId);
      this.requestSession.delete(requestId);
      this.emit('permissionResolved', sessionId, requestId);
    });

    runtime.on('complete', (sessionId, claudeSessionId) => {
      this.sessionEngine.delete(sessionId);
      this.clearRequestEngineBySession(sessionId);
      this.emit('complete', sessionId, claudeSessionId);
    });

    runtime.on('error', (sessionId, error) => {
      this.sessionEngine.delete(sessionId);
      this.clearRequestEngineBySession(sessionId);
      // emitErrorSafe：见该方法注释——无监听者时降级 warn，不让转发层炸启动链。
      this.emitErrorSafe(sessionId, error);
    });

    runtime.on('sessionStopped', (sessionId) => {
      this.emit('sessionStopped', sessionId);
    });
  }

  private clearRequestEngineBySession(sessionId: string): void {
    for (const [requestId, requestSessionId] of this.requestSession.entries()) {
      if (requestSessionId !== sessionId) continue;
      this.requestSession.delete(requestId);
      this.requestEngine.delete(requestId);
    }
  }

  private safeResolveEngine(): CoworkAgentEngine {
    this.currentEngine = this.getCurrentEngine();
    return this.currentEngine;
  }
}
