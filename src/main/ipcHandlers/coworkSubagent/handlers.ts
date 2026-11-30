import { ipcMain } from 'electron';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';

export interface CoworkSubagentRuntimeAdapter {
  getSubTaskHistory: (
    parentSessionId: string,
    agentId: string,
    sessionKey?: string,
  ) => Promise<unknown>;
  listSubagentRuns: (parentSessionId: string) => unknown[];
  listSubagentRunsByAgent: (
    agentId: string,
    limit: number,
    offset: number,
  ) => { runs: unknown[]; hasMore: boolean };
  listRunningSubagentParentSessionIds: () => string[];
}

export interface CoworkSubagentEngineRouter {
  deleteSubagentSession: (parentSessionId: string, runId: string) => Promise<boolean>;
}

export interface CoworkSubagentHandlerDeps {
  getOpenClawRuntimeAdapter: () => CoworkSubagentRuntimeAdapter | null;
  getCoworkEngineRouter: () => CoworkSubagentEngineRouter;
  /**
   * 父会话 id 是否可用。
   *
   * 曾经用来判「父会话是否归当前账号」，账号隔离已下线（2026-10-08）后只剩
   * 「id 非空」这一层校验，判定与 main.ts 的会话出口同源。
   */
  isSessionAccessibleForCurrentAccount: (sessionId: string | null | undefined) => boolean;
}

/** 从 adapter 返回的运行记录里取父会话 id（adapter 的返回类型是 unknown）。 */
const readParentSessionId = (run: unknown): string | null => {
  if (!run || typeof run !== 'object') return null;
  const value = (run as { parentSessionId?: unknown }).parentSessionId;
  return typeof value === 'string' ? value.trim() : null;
};

export function registerCoworkSubagentHandlers(deps: CoworkSubagentHandlerDeps): void {
  const {
    getOpenClawRuntimeAdapter,
    getCoworkEngineRouter,
    isSessionAccessibleForCurrentAccount,
  } = deps;

  ipcMain.handle(
    CoworkIpcChannel.SubTaskHistory,
    async (
      _event,
      options: {
        parentSessionId: string;
        agentId: string;
        sessionKey?: string;
      },
    ) => {
      const adapter = getOpenClawRuntimeAdapter();
      if (!adapter) {
        return { success: false, error: 'Runtime adapter not available' };
      }
      if (!isSessionAccessibleForCurrentAccount(options?.parentSessionId)) {
        return { success: false, error: 'Session not found' };
      }
      try {
        const messages = await adapter.getSubTaskHistory(
          options.parentSessionId,
          options.agentId,
          options.sessionKey,
        );
        return { success: true, messages };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to fetch subagent history',
        };
      }
    },
  );

  ipcMain.handle(CoworkIpcChannel.SubagentList, async (_event, options: { parentSessionId: string }) => {
    const adapter = getOpenClawRuntimeAdapter();
    if (!adapter) return { success: true, runs: [] };
    if (!isSessionAccessibleForCurrentAccount(options?.parentSessionId)) {
      return { success: false, error: 'Session not found', runs: [] };
    }
    const runs = adapter.listSubagentRuns(options.parentSessionId);
    return { success: true, runs };
  });

  ipcMain.handle(
    CoworkIpcChannel.SubagentListByAgent,
    async (_event, options: { agentId: string; limit?: number; offset?: number }) => {
      const adapter = getOpenClawRuntimeAdapter();
      if (!adapter) return { success: true, runs: [], hasMore: false };
      const result = adapter.listSubagentRunsByAgent(
        options.agentId,
        options.limit ?? 20,
        options.offset ?? 0,
      );
      // 这条路径只按 agentId 取，挡不住跨账号：内置助手 'main' 是所有账号共用
      // 的，A 挂在 main 下的运行记录（含父会话标题）会被 B 列出来。store 层那条
      // SQL 没带 owner（subagent_runs 表本身也没有账号列），所以在出口按父会话
      // 归属再筛一遍 —— 分页边界会因此略微不准，安全优先。
      const runs = result.runs.filter(run => isSessionAccessibleForCurrentAccount(readParentSessionId(run)));
      return { success: true, ...result, runs };
    },
  );

  ipcMain.handle(CoworkIpcChannel.SubagentRunningParents, async () => {
    const adapter = getOpenClawRuntimeAdapter();
    if (!adapter) return { success: true, parentSessionIds: [] };
    const parentSessionIds = adapter
      .listRunningSubagentParentSessionIds()
      .filter(parentSessionId => isSessionAccessibleForCurrentAccount(parentSessionId));
    return { success: true, parentSessionIds };
  });

  ipcMain.handle(
    CoworkIpcChannel.SubagentDelete,
    async (_event, options: { parentSessionId: string; runId: string }) => {
      const adapter = getOpenClawRuntimeAdapter();
      if (!adapter) {
        return { success: false, error: 'Runtime adapter not available' };
      }
      if (!isSessionAccessibleForCurrentAccount(options?.parentSessionId)) {
        return { success: false, error: 'Session not found' };
      }
      try {
        const deleted = await getCoworkEngineRouter().deleteSubagentSession(
          options.parentSessionId,
          options.runId,
        );
        return { success: true, deleted };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to delete subagent session',
        };
      }
    },
  );
}