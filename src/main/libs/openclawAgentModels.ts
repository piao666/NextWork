import path from 'node:path';

import { isDesignedAgentAvatarIcon } from '../../shared/agent/avatar';
import { OpenClawProviderId } from '../../shared/providers/constants';
import { SkillCatalog } from '../../shared/skills/constants';
import type { Agent } from '../coworkStore';

type BuildManagedAgentEntriesInput = {
  agents: Agent[];
  fallbackPrimaryModel: string;
  stateDir?: string;
  availableProviders?: ProviderModelCatalog;
  omitCwd?: boolean;
  resolveSkillKey?: (skillId: string) => string;
  defaultSkillKeys?: string[];
};

export type ProviderModelCatalog = Record<string, { models: Array<{ id: string }> }>;

export const OpenClawAgentOwnership = {
  Explicit: 'explicit',
} as const;

export type ManagedSessionModelTarget = {
  providerId: string;
  modelId: string;
  primaryModel: string;
};

export type QualifiedAgentModelRefResolution =
  | { status: 'qualified'; primaryModel: string }
  | { status: 'ambiguous'; modelId: string; providerIds: string[] }
  | { status: 'unresolved'; modelId: string };

export const ServerModelRefResolutionStatus = {
  Server: 'server',
  NonServer: 'non_server',
  Ambiguous: 'ambiguous',
  RefreshRequired: 'refresh_required',
  Unresolved: 'unresolved',
} as const;

export type ServerModelRefResolutionStatus =
  typeof ServerModelRefResolutionStatus[keyof typeof ServerModelRefResolutionStatus];

export type ServerModelRefResolution =
  | {
    status: typeof ServerModelRefResolutionStatus.Server;
    modelId: string;
    primaryModel: string;
  }
  | {
    status: typeof ServerModelRefResolutionStatus.NonServer;
    modelId: string;
    providerIds: string[];
  }
  | {
    status: typeof ServerModelRefResolutionStatus.Ambiguous;
    modelId: string;
    providerIds: string[];
  }
  | {
    status: typeof ServerModelRefResolutionStatus.RefreshRequired;
    modelId: string;
  }
  | {
    status: typeof ServerModelRefResolutionStatus.Unresolved;
    modelId: string;
  };

export function shouldSyncServerModelConfig(options: {
  metadataChanged: boolean;
  modelsMissingFromConfig: boolean;
  forceConfigSync?: boolean;
}): boolean {
  return options.forceConfigSync === true
    || options.metadataChanged
    || options.modelsMissingFromConfig;
}

export async function syncServerModelConfigIfNeeded(options: {
  metadataChanged: boolean;
  modelsMissingFromConfig: boolean;
  forceConfigSync?: boolean;
  sync: () => Promise<{ success: boolean; error?: string }>;
}): Promise<boolean> {
  if (!shouldSyncServerModelConfig(options)) {
    return false;
  }

  const result = await options.sync();
  if (!result.success) {
    throw new Error(result.error || 'Failed to sync server model configuration.');
  }
  return true;
}

const LegacyQualifiedProviderMigration: Record<string, readonly string[]> = {
  [OpenClawProviderId.OpenAI]: [OpenClawProviderId.OpenAICodex],
  [OpenClawProviderId.Minimax]: [OpenClawProviderId.MinimaxPortal],
  [OpenClawProviderId.OpenAICodex]: [OpenClawProviderId.OpenAI],
};

function normalizeSubagentAllowAgentIds(agent: Agent): string[] {
  const seen = new Set<string>();
  const allowAgentIds: string[] = [];
  const selfId = agent.id.trim();
  for (const id of agent.subagentAllowAgentIds ?? []) {
    const normalized = id.trim();
    if (!normalized || normalized === selfId || seen.has(normalized)) continue;
    seen.add(normalized);
    allowAgentIds.push(normalized);
  }
  return allowAgentIds;
}

function buildSubagentConfig(agent: Agent): Record<string, unknown> | undefined {
  const selectedAgentIds = normalizeSubagentAllowAgentIds(agent);
  const selfId = agent.id.trim();
  if (!selfId || selectedAgentIds.length === 0) {
    return undefined;
  }
  return {
    allowAgents: [selfId, ...selectedAgentIds],
    requireAgentId: true,
  };
}

export function parsePrimaryModelRef(primaryModel: string): ManagedSessionModelTarget | null {
  const normalized = primaryModel.trim();
  const slashIndex = normalized.indexOf('/');
  if (!normalized || slashIndex <= 0 || slashIndex === normalized.length - 1) {
    return null;
  }

  const providerId = normalized.slice(0, slashIndex).trim();
  const modelId = normalized.slice(slashIndex + 1).trim();
  if (!providerId || !modelId) {
    return null;
  }

  return {
    providerId,
    modelId,
    primaryModel: `${providerId}/${modelId}`,
  };
}

export function resolveManagedSessionModelTarget(options: {
  agentModel: string;
  fallbackPrimaryModel: string;
  availableProviders: ProviderModelCatalog;
  currentProviderId?: string;
}): ManagedSessionModelTarget {
  const fallbackTarget = parsePrimaryModelRef(options.fallbackPrimaryModel);
  const explicitModel = options.agentModel.trim();
  const currentProviderId = options.currentProviderId?.trim() || '';

  if (!explicitModel) {
    if (fallbackTarget) return fallbackTarget;
    return {
      providerId: currentProviderId,
      modelId: '',
      primaryModel: currentProviderId ? `${currentProviderId}/` : '',
    };
  }

  const explicitTarget = parsePrimaryModelRef(explicitModel);
  if (explicitTarget) {
    return explicitTarget;
  }

  const matchingProviders = Object.entries(options.availableProviders)
    .filter(([, config]) => config.models.some((model) => model.id === explicitModel))
    .map(([providerId]) => providerId);

  if (fallbackTarget && matchingProviders.includes(fallbackTarget.providerId)) {
    return {
      providerId: fallbackTarget.providerId,
      modelId: explicitModel,
      primaryModel: `${fallbackTarget.providerId}/${explicitModel}`,
    };
  }

  if (matchingProviders.length === 1) {
    return {
      providerId: matchingProviders[0],
      modelId: explicitModel,
      primaryModel: `${matchingProviders[0]}/${explicitModel}`,
    };
  }

  if (currentProviderId) {
    return {
      providerId: currentProviderId,
      modelId: explicitModel,
      primaryModel: `${currentProviderId}/${explicitModel}`,
    };
  }

  if (fallbackTarget) {
    return {
      providerId: fallbackTarget.providerId,
      modelId: explicitModel,
      primaryModel: `${fallbackTarget.providerId}/${explicitModel}`,
    };
  }

  return {
    providerId: '',
    modelId: explicitModel,
    primaryModel: explicitModel,
  };
}

export function resolveQualifiedAgentModelRef(options: {
  agentModel: string;
  availableProviders: ProviderModelCatalog;
}): QualifiedAgentModelRefResolution {
  const explicitModel = options.agentModel.trim();
  if (!explicitModel) {
    return { status: 'unresolved', modelId: '' };
  }

  const explicitTarget = parsePrimaryModelRef(explicitModel);
  if (explicitTarget) {
    const providerModels = options.availableProviders[explicitTarget.providerId]?.models ?? [];
    if (providerModels.some((model) => model.id === explicitTarget.modelId)) {
      return {
        status: 'qualified',
        primaryModel: explicitTarget.primaryModel,
      };
    }

    const migrationProviders = LegacyQualifiedProviderMigration[explicitTarget.providerId] ?? [];
    const matchingProviders = Object.entries(options.availableProviders)
      .filter(([providerId, config]) => (
        migrationProviders.includes(providerId)
        && config.models.some((model) => model.id === explicitTarget.modelId)
      ))
      .map(([providerId]) => providerId);

    if (matchingProviders.length === 1) {
      return {
        status: 'qualified',
        primaryModel: `${matchingProviders[0]}/${explicitTarget.modelId}`,
      };
    }

    return {
      status: 'qualified',
      primaryModel: explicitTarget.primaryModel,
    };
  }

  const matchingProviders = Object.entries(options.availableProviders)
    .filter(([, config]) => config.models.some((model) => model.id === explicitModel))
    .map(([providerId]) => providerId);

  if (matchingProviders.length === 1) {
    return {
      status: 'qualified',
      primaryModel: `${matchingProviders[0]}/${explicitModel}`,
    };
  }

  if (matchingProviders.length > 1) {
    return {
      status: 'ambiguous',
      modelId: explicitModel,
      providerIds: matchingProviders,
    };
  }

  return {
    status: 'unresolved',
    modelId: explicitModel,
  };
}

/**
 * 判断一个已限定（provider/model）的 ref 是否悬空 —— provider 在本机目录里，
 * 但这个模型不在它的 models[] 里。服务端把模型下架后，别处（agents 表的默认
 * 模型、会话 override）攥着的旧 ref 就是这个形态；它会原样写进 openclaw.json，
 * 引擎随即判它不在 models.providers[...].models[] 里并拒绝整个 turn
 * （见 openclaw/src/agents/embedded-agent-runner/model.ts）。
 *
 * provider 整个不在目录里的情况**不算**悬空：ref 可能指向尚未注册的
 * provider，该语义由 resolveQualifiedAgentModelRef 的 fallback 刻意保留。
 */
export function isDanglingAgentModelRef(
  modelRef: string,
  availableProviders: ProviderModelCatalog,
): boolean {
  const target = parsePrimaryModelRef(modelRef.trim());
  if (!target) return false;
  const providerModels = availableProviders[target.providerId]?.models;
  if (!providerModels) return false;
  return !providerModels.some((model) => model.id === target.modelId);
}

/**
 * Resolve whether a run model reference belongs to lobsterai-server without
 * silently assigning a historical bare id to the wrong provider.
 *
 * The candidate callback is intentionally checked before accepting a custom
 * provider match. This keeps a stale bare package K3 id fail-closed while the
 * authenticated package catalog is still loading.
 */
export function resolveServerModelRefForRun(options: {
  modelRef: string;
  availableProviders: ProviderModelCatalog;
  isKnownServerModelCandidate?: (modelId: string) => boolean;
}): ServerModelRefResolution {
  const modelRef = options.modelRef.trim();
  if (!modelRef) {
    return {
      status: ServerModelRefResolutionStatus.Unresolved,
      modelId: '',
    };
  }

  const explicitTarget = parsePrimaryModelRef(modelRef);
  if (explicitTarget) {
    if (explicitTarget.providerId === OpenClawProviderId.LobsteraiServer) {
      return {
        status: ServerModelRefResolutionStatus.Server,
        modelId: explicitTarget.modelId,
        primaryModel: explicitTarget.primaryModel,
      };
    }
    return {
      status: ServerModelRefResolutionStatus.NonServer,
      modelId: explicitTarget.modelId,
      providerIds: [explicitTarget.providerId],
    };
  }

  const matchingProviders = Object.entries(options.availableProviders)
    .filter(([, config]) => config.models.some(model => model.id === modelRef))
    .map(([providerId]) => providerId);
  const serverMatched = matchingProviders.includes(OpenClawProviderId.LobsteraiServer);

  if (serverMatched && matchingProviders.length === 1) {
    return {
      status: ServerModelRefResolutionStatus.Server,
      modelId: modelRef,
      primaryModel: `${OpenClawProviderId.LobsteraiServer}/${modelRef}`,
    };
  }
  if (serverMatched) {
    return {
      status: ServerModelRefResolutionStatus.Ambiguous,
      modelId: modelRef,
      providerIds: matchingProviders,
    };
  }
  if (options.isKnownServerModelCandidate?.(modelRef)) {
    return {
      status: ServerModelRefResolutionStatus.RefreshRequired,
      modelId: modelRef,
    };
  }
  if (matchingProviders.length === 0) {
    return {
      status: ServerModelRefResolutionStatus.Unresolved,
      modelId: modelRef,
    };
  }
  return {
    status: ServerModelRefResolutionStatus.NonServer,
    modelId: modelRef,
    providerIds: matchingProviders,
  };
}

export function buildAgentEntry(
  agent: Agent,
  fallbackPrimaryModel: string,
  options?: {
    workspace?: string;
    availableProviders?: ProviderModelCatalog;
    /** v2026.8.x schema rejects agents.*.cwd; set true to omit it. */
    omitCwd?: boolean;
    resolveSkillKey?: (skillId: string) => string;
    defaultSkillKeys?: string[];
  },
): Record<string, unknown> {
  const qualified = resolveQualifiedAgentModelRef({
    agentModel: agent.model,
    availableProviders: options?.availableProviders ?? {},
  });
  // 悬空 ref 回退：provider 在目录里、但这个模型不在它的 models[] 里（服务端
  // 已下架）。resolveQualifiedAgentModelRef 对带斜杠的 ref 一律判 qualified
  // 并原样保留，于是这个悬空 ref 会被写进 agents[].model.primary，引擎随即判
  // 它不在 providers 清单里而拒绝整个 turn。回退到有效默认模型。
  const qualifiedPrimaryModel = qualified.status === 'qualified' ? qualified.primaryModel : '';
  const primaryModel = qualifiedPrimaryModel
    && !isDanglingAgentModelRef(qualifiedPrimaryModel, options?.availableProviders ?? {})
    ? qualifiedPrimaryModel
    : fallbackPrimaryModel;
  const legacyIcon = isDesignedAgentAvatarIcon(agent.icon) ? '' : agent.icon;
  const subagentConfig = buildSubagentConfig(agent);
  const normalizedSkillIds = agent.skillIds
    ?.map(skillId => options?.resolveSkillKey?.(skillId) ?? skillId)
    .filter(skillKey => skillKey !== SkillCatalog.Id);
  const skillAllowlist = normalizedSkillIds?.length
    ? Array.from(new Set(normalizedSkillIds))
    : options?.defaultSkillKeys;

  return {
    id: agent.id,
    ...(agent.name ? { name: agent.name } : {}),
    ...(agent.name || legacyIcon ? {
      identity: {
        ...(agent.name ? { name: agent.name } : {}),
        ...(legacyIcon ? { emoji: legacyIcon } : {}),
      },
    } : {}),
    ...(skillAllowlist ? { skills: skillAllowlist } : {}),
    ...(subagentConfig ? { subagents: subagentConfig } : {}),
    ...(options?.workspace ? { workspace: options.workspace } : {}),
    ...(!options?.omitCwd && agent.workingDirectory?.trim() ? { cwd: path.resolve(agent.workingDirectory.trim()) } : {}),
    model: {
      primary: primaryModel,
    },
  };
}

export function buildManagedAgentEntries({
  agents,
  fallbackPrimaryModel,
  stateDir,
  availableProviders,
  omitCwd = false,
  resolveSkillKey,
  defaultSkillKeys,
}: BuildManagedAgentEntriesInput): Array<Record<string, unknown>> {
  return agents
    .filter((agent) => agent.id !== 'main' && agent.enabled)
    .map((agent) => buildAgentEntry(agent, fallbackPrimaryModel, {
      ...(stateDir ? { workspace: path.join(stateDir, `workspace-${agent.id}`) } : {}),
      availableProviders,
      omitCwd,
      resolveSkillKey,
      defaultSkillKeys,
    }));
}

// Provider IDs that were renamed in past refactors. Any stored agent model ref
// using an old ID is rewritten to the current ID on startup.
const RENAMED_PROVIDER_IDS: Record<string, string> = {
  'github-copilot': 'lobsterai-copilot',
};

/**
 * Migrate unqualified or renamed agent model refs to fully-qualified form.
 * Returns the number of agents whose model binding was updated.
 */
export function migrateAgentModelRefs(options: {
  defaultModelRef: string;
  availableProviders: ProviderModelCatalog;
  agents: Agent[];
  updateAgent: (id: string, patch: { model: string }) => void;
}): number {
  const { defaultModelRef, availableProviders, agents, updateAgent } = options;
  if (!defaultModelRef) return 0;

  let changed = 0;

  for (const agent of agents) {
    let normalizedModel = agent.model.trim();
    if (!normalizedModel) continue;

    // Apply explicit provider rename map before qualification so that renamed
    // provider IDs (e.g. 'github-copilot' → 'lobsterai-copilot') are corrected
    // even though resolveQualifiedAgentModelRef treats any slash-ref as valid.
    const slashIdx = normalizedModel.indexOf('/');
    if (slashIdx > 0) {
      const storedProviderId = normalizedModel.slice(0, slashIdx);
      const renamedId = RENAMED_PROVIDER_IDS[storedProviderId];
      if (renamedId) {
        normalizedModel = `${renamedId}${normalizedModel.slice(slashIdx)}`;
      }
    }

    const qualification = resolveQualifiedAgentModelRef({
      agentModel: normalizedModel,
      availableProviders,
    });

    if (qualification.status === 'ambiguous') {
      console.warn(
        `[Main] Skipped ambiguous agent model migration for "${agent.id}" because "${qualification.modelId}" matches multiple providers: ${qualification.providerIds.join(', ')}`,
      );
      continue;
    }

    // 悬空 ref 纠正：这是 agent 级默认模型唯一的清道夫。session 级 override
    // 由 openclawRuntimeAdapter 的 isRetiredServerModelRef 清理，agents 表里
    // 这份没人管 —— 新会话 override 为空，本轮模型落到的正是它，于是「auto
    // 报错后开新对话仍然报错」（诊断包 2026-10-13 d7a23739：agent.model =
    // lobsterai-server/deepseek-v4.1-flash，而服务端清单已无此模型）。
    if (
      qualification.status === 'qualified'
      && isDanglingAgentModelRef(qualification.primaryModel, availableProviders)
    ) {
      // 落到哪儿按**主 / 非主 agent** 分流（2026-10-26 之四）：
      // - 主 agent 回落平台默认 —— 它的 model 是 auto 的意图分类基线，必须有值；
      // - 非主 agent **清空**：`agents.model` 非空现在的含义是"用户选过这个模型"，
      //   把下架的引用悄悄换成平台默认等于**伪造一次用户选择**（数字员工设置页会
      //   显示一个他从没选过的模型，且它从此按手选跑、不再走 auto）。清空 = 跟随
      //   auto，而 auto 那条路本来就有自愈链接住失效基线（见 CoworkPromptInput 的
      //   auto heal effect）。
      const isPrimaryAgent = agent.id === 'main' || agent.isDefault === true;
      const fallbackModel = isPrimaryAgent ? defaultModelRef : '';
      console.warn(
        `[Main] Agent "${agent.id}" pinned the retired model "${agent.model.trim()}"; `
        + `falling back to "${fallbackModel || '(none — auto)'}".`,
      );
      updateAgent(agent.id, { model: fallbackModel });
      changed += 1;
      continue;
    }

    if (qualification.status !== 'qualified' || qualification.primaryModel === agent.model.trim()) {
      continue;
    }

    updateAgent(agent.id, { model: qualification.primaryModel });
    changed += 1;
  }

  return changed;
}
