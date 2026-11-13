import { ipcMain } from 'electron';

import {
  AgentId,
  AgentIpcChannel,
  type AgentLegacyIdentityCleanupResult,
  AgentLegacyIdentityCleanupStatus,
} from '../../../shared/agent/constants';
import type { AgentManager } from '../../agentManager';
import type { AgentReadEntry, CoworkStore, UpdateAgentRequest } from '../../coworkStore';
import type { IMGatewayManager } from '../../im';
import { bindCreatedAgent } from '../../im/agentCreationBindings';
import type { CoworkEngineRouter } from '../../libs/agentEngine';
import { recordGatewayConnectionEvent } from '../../libs/agentEngine/gatewayConnectionDiagnostics';
import { cleanupLegacyAgentsMdIdentityBlockInWorkspace } from '../../libs/openclawAgentsMdIdentityMigration';
import {
  isInsideInstallDirectory,
  WORK_DIR_INSIDE_INSTALL_DIR_MESSAGE,
} from '../../libs/workingDirectoryGuard';
import { createAgentWithProfile, type CreateAgentWithProfileRequest } from './createWithProfile';

type SyncOpenClawConfig = (options: {
  reason: string;
  restartGatewayIfRunning?: boolean;
}) => Promise<{
  success: boolean;
  changed: boolean;
  error?: string;
}>;

export interface AgentHandlerDeps {
  getAgentManager: () => AgentManager;
  getCoworkStore: () => CoworkStore;
  getCoworkEngineRouter: () => CoworkEngineRouter;
  getIMGatewayManager: () => IMGatewayManager | null;
  refreshImSessionWorkingDirectoriesForAgent: (agentId: string) => number;
  resolveAgentWorkspacePath: (agentId: string) => string;
  syncOpenClawConfig: SyncOpenClawConfig;
}

const buildLegacyIdentityCleanupFailure = (
  error: unknown,
): Extract<AgentLegacyIdentityCleanupResult, { status: typeof AgentLegacyIdentityCleanupStatus.Failed }> => ({
  status: AgentLegacyIdentityCleanupStatus.Failed,
  error: error instanceof Error ? error.message : String(error),
});

async function cleanupLegacyIdentityBlockForAgent(
  agentId: string,
  deps: Pick<
    AgentHandlerDeps,
    'getAgentManager' | 'resolveAgentWorkspacePath' | 'syncOpenClawConfig'
  >,
): Promise<AgentLegacyIdentityCleanupResult> {
  if (agentId !== AgentId.Main && deps.getAgentManager().getAgent(agentId) === null) {
    return buildLegacyIdentityCleanupFailure(`Agent ${agentId} not found`);
  }

  const syncResult = await deps.syncOpenClawConfig({ reason: 'agent-identity-cleanup-prereq' });
  if (!syncResult.success) {
    return buildLegacyIdentityCleanupFailure(syncResult.error || 'OpenClaw config sync failed before cleanup.');
  }

  const workspacePath = deps.resolveAgentWorkspacePath(agentId);
  const result = cleanupLegacyAgentsMdIdentityBlockInWorkspace(workspacePath);
  if (result.status === AgentLegacyIdentityCleanupStatus.Cleaned) {
    console.log(
      `[OpenClaw] Cleaned legacy AGENTS.md identity block for agent ${agentId}; backup=${result.backupPath}`,
    );
  } else if (result.status === AgentLegacyIdentityCleanupStatus.Failed) {
    console.warn(
      `[OpenClaw] Failed to clean legacy AGENTS.md identity block for agent ${agentId}: ${result.error}`,
    );
  }
  return result;
}

export function registerAgentHandlers(deps: AgentHandlerDeps): void {
  const {
    getAgentManager,
    getCoworkStore,
    getCoworkEngineRouter,
    getIMGatewayManager,
    refreshImSessionWorkingDirectoriesForAgent,
    syncOpenClawConfig,
  } = deps;

  ipcMain.handle(AgentIpcChannel.List, async () => {
    try {
      const agents = getAgentManager().listAgents();
      return { success: true, agents };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list agents',
      };
    }
  });

  ipcMain.handle(AgentIpcChannel.Get, async (_event, id: string) => {
    try {
      const agent = getAgentManager().getAgent(id);
      return { success: true, agent };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get agent',
      };
    }
  });

  ipcMain.handle(
    AgentIpcChannel.Create,
    async (_event, request: CreateAgentWithProfileRequest) => {
      try {
        // 护栏(2026-11-13 杜英含事故):创建时带的工作目录同样禁止落在安装目录内。
        if (request?.workingDirectory !== undefined && isInsideInstallDirectory(request.workingDirectory)) {
          return { success: false, error: WORK_DIR_INSIDE_INSTALL_DIR_MESSAGE };
        }
        const agent = createAgentWithProfile(request, getAgentManager(), deps.resolveAgentWorkspacePath,
          (agentId, bindings) => bindCreatedAgent(getIMGatewayManager, agentId, bindings));
        syncOpenClawConfig({ reason: 'agent-created' }).catch(err => {
          console.error('[OpenClaw] config sync after agent-created failed:', err);
        });
        return { success: true, agent };
      } catch (error) {
        console.error('[Agents] Failed to create agent', { presetId: request?.presetId }, error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to create agent',
        };
      }
    },
  );

  ipcMain.handle(
    AgentIpcChannel.Update,
    async (_event, id: string, updates: UpdateAgentRequest) => {
      try {
        // 护栏(2026-11-13 杜英含事故):工作目录禁止落在程序安装目录内,
        // 否则版本更新时安装器整树替换会把嵌套的产物一并卷走。渲染侧选目录时
        // 有交互级拦截,这里是主进程闸门,双保险。
        if (updates.workingDirectory !== undefined && isInsideInstallDirectory(updates.workingDirectory)) {
          return { success: false, error: WORK_DIR_INSIDE_INSTALL_DIR_MESSAGE };
        }
        const previousAgent = getAgentManager().getAgent(id);
        const previousWorkingDirectory = previousAgent?.workingDirectory?.trim() || '';
        const nextWorkingDirectory = updates.workingDirectory?.trim() || '';
        const workingDirectoryChanged =
          updates.workingDirectory !== undefined
          && previousAgent !== null
          && previousWorkingDirectory !== nextWorkingDirectory;
        const agent = getAgentManager().updateAgent(id, updates);
        if (workingDirectoryChanged && agent) {
          refreshImSessionWorkingDirectoriesForAgent(agent.id);
        }
        const shouldSyncOpenClawConfig = Object.keys(updates).some(
          key => key !== 'pinned' && key !== 'sortOrder',
        );
        if (shouldSyncOpenClawConfig) {
          recordGatewayConnectionEvent('config-sync-requested', {
            id,
            reason: workingDirectoryChanged ? 'agent-working-directory-updated' : 'agent-updated',
            workingDirectoryChanged,
          });
          syncOpenClawConfig({
            reason: workingDirectoryChanged ? 'agent-working-directory-updated' : 'agent-updated',
            // 方案A: 选文件夹只做 config hot-update,不再整进程 hard-restart。
            // cwd 变更已由 refreshImSessionWorkingDirectoriesForAgent 热更新;下一条消息
            // main.ts 会重新读 agent.workingDirectory 并同步到 session.cwd,无需重启 gateway。
            restartGatewayIfRunning: false,
          }).catch(err => {
            console.error('[OpenClaw] config sync after agent update failed:', err);
          });
        }
        return { success: true, agent };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update agent',
        };
      }
    },
  );

  ipcMain.handle(AgentIpcChannel.Reorder, async (_event, agentIds: string[]) => {
    try {
      const agents = getAgentManager().reorderAgents(agentIds);
      return { success: true, agents };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to reorder agents',
      };
    }
  });

  ipcMain.handle(AgentIpcChannel.MarkAsUsed, async (_event, id: string) => {
    try {
      getAgentManager().markAgentAsUsed(id);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to mark agent as used',
      };
    }
  });

  ipcMain.handle(AgentIpcChannel.MarkReadAtEntry, async (_event, id: string, entry: AgentReadEntry) => {
    try {
      getAgentManager().markAgentReadAtEntry(id, entry);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to mark agent read at entry',
      };
    }
  });

  ipcMain.handle(AgentIpcChannel.CleanupLegacyIdentityBlock, async (_event, id: string) => {
    try {
      const result = await cleanupLegacyIdentityBlockForAgent(id, deps);
      return { success: true, result };
    } catch (error) {
      const result = buildLegacyIdentityCleanupFailure(error);
      console.warn(`[OpenClaw] Failed to clean legacy AGENTS.md identity block for agent ${id}: ${result.error}`);
      return { success: false, result, error: result.error };
    }
  });

  ipcMain.handle(AgentIpcChannel.Delete, async (_event, id: string) => {
    try {
      const agentExists = id !== AgentId.Main && getAgentManager().getAgent(id) !== null;
      const deletedSessionIds = agentExists ? getCoworkStore().listSessionIdsByAgent(id) : [];
      const router = getCoworkEngineRouter();
      for (const sessionId of deletedSessionIds) {
        router.stopSession(sessionId);
      }

      const result = getAgentManager().deleteAgent(id);

      try {
        const imStore = getIMGatewayManager()?.getIMStore();
        if (imStore) {
          const imSettings = imStore.getIMSettings();
          const bindings = imSettings.platformAgentBindings;
          if (bindings) {
            let changed = false;
            for (const [platform, agentId] of Object.entries(bindings)) {
              if (agentId === id) {
                delete bindings[platform];
                changed = true;
              }
            }
            if (changed) {
              imStore.setIMSettings({ platformAgentBindings: bindings });
            }
          }
        }
      } catch {
        // IM store may not be initialised yet; safe to ignore.
      }

      if (result) {
        for (const sessionId of deletedSessionIds) {
          try {
            getIMGatewayManager()?.getIMStore()?.deleteSessionMappingByCoworkSessionId(sessionId);
          } catch {
            // IM store may not be initialised yet; safe to ignore.
          }
          try {
            router.onSessionDeleted(sessionId);
          } catch {
            // Router may not be initialised yet; safe to ignore.
          }
        }
      }

      syncOpenClawConfig({ reason: 'agent-deleted' }).catch(err => {
        console.error('[OpenClaw] config sync after agent-deleted failed:', err);
      });
      return { success: true, deleted: result, deletedSessionIds: result ? deletedSessionIds : [] };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete agent',
      };
    }
  });

  ipcMain.handle(AgentIpcChannel.Presets, async () => {
    try {
      const presets = getAgentManager().getPresetAgents();
      return { success: true, presets };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get presets',
      };
    }
  });

  ipcMain.handle(AgentIpcChannel.PresetTemplates, async () => {
    try {
      const presets = getAgentManager().getAllPresetAgents();
      return { success: true, presets };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get preset templates',
      };
    }
  });

  ipcMain.handle(AgentIpcChannel.AddPreset, async (_event, presetId: string) => {
    try {
      const agent = getAgentManager().addPresetAgent(presetId);
      syncOpenClawConfig({ reason: 'agent-preset-added' }).catch(err => {
        console.error('[OpenClaw] config sync after agent-preset-added failed:', err);
      });
      return { success: true, agent };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add preset agent',
      };
    }
  });
}
