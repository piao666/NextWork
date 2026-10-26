import type {
  Agent,
  AgentReadEntry,
  CoworkStore,
  CreateAgentRequest,
  UpdateAgentRequest,
} from './coworkStore';
import { PRESET_AGENTS, type PresetAgent, presetToCreateRequest } from './presetAgents';

/**
 * AgentManager handles CRUD operations for agents and preset agent installation.
 * Agents are stored in the SQLite `agents` table via CoworkStore.
 */
export class AgentManager {
  private store: CoworkStore;

  constructor(store: CoworkStore) {
    this.store = store;
  }

  listAgents(): Agent[] {
    return this.store.listAgents();
  }

  getAgent(agentId: string): Agent | null {
    return this.store.getAgent(agentId);
  }

  getDefaultAgent(): Agent {
    const agents = this.store.listAgents();
    return agents.find(a => a.isDefault) || agents[0];
  }

  /**
   * 新建数字员工。
   *
   * ⚠️ **不再用 `defaultModel` 填空**（2026-10-26 之四）：`agents.model` 现在承载
   * 「这个员工最后一次的档位」，**空 = 跟随 auto**（见 CoworkPromptInput 的
   * persistAgentModelChoice，以及下面的 backfill 纪律）。以前这里 `|| defaultModel`
   * 会给每个新建/预设员工自动填上平台默认模型，于是"显式设过模型"与"从没设过"在
   * 数据层完全同形 —— 用户看到设置页写着某个模型、进对话却是 auto，就是这一层
   * 造成的。用户显式填了（`request.model`）才写。
   */
  createAgent(request: CreateAgentRequest): Agent {
    return this.store.createAgent({
      ...request,
      model: request.model?.trim() || '',
      workingDirectory: request.workingDirectory?.trim() || '',
    });
  }

  updateAgent(agentId: string, updates: UpdateAgentRequest): Agent | null {
    return this.store.updateAgent(agentId, {
      ...updates,
      ...(updates.workingDirectory !== undefined
        ? { workingDirectory: updates.workingDirectory.trim() }
        : {}),
    });
  }

  reorderAgents(agentIds: string[]): Agent[] {
    return this.store.reorderAgents(agentIds);
  }

  deleteAgent(agentId: string): boolean {
    return this.store.deleteAgent(agentId);
  }

  markAgentAsUsed(agentId: string): void {
    this.store.markAgentAsUsed(agentId);
  }

  markAgentReadAtEntry(agentId: string, entry: AgentReadEntry): void {
    this.store.markAgentReadAtEntry(agentId, entry);
  }

  // --- Preset agents ---

  getPresetAgents(): PresetAgent[] {
    const existingAgents = this.store.listAgents();
    const existingPresetIds = new Set(
      existingAgents.filter(a => a.source === 'preset').map(a => a.presetId)
    );
    // Only return presets that haven't been added yet
    return PRESET_AGENTS.filter(p => !existingPresetIds.has(p.id));
  }

  getAllPresetAgents(): PresetAgent[] {
    return PRESET_AGENTS;
  }

  addPresetAgent(presetId: string): Agent | null {
    const preset = PRESET_AGENTS.find(p => p.id === presetId);
    if (!preset) return null;

    // Check if already installed
    const existing = this.store.getAgent(preset.id);
    if (existing) return existing;

    // 预设员工不写 model：空 = 跟随 auto（2026-10-26 之四，见 createAgent 注释）。
    return this.store.createAgent({
      ...presetToCreateRequest(preset),
      model: '',
      workingDirectory: '',
    });
  }
}
