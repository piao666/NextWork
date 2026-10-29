import fs from 'node:fs';
import path from 'node:path';

import { AGENTS_MANAGED_MARKER, DistillationLimits, ProfileFile } from '../../../shared/agentDistillation/contracts';
import { assertSafePath, writeProfileText } from '../../agentDistillation/safeFiles';
import type { AgentManager } from '../../agentManager';
import type { Agent, CreateAgentRequest } from '../../coworkStore';

export type CreateAgentWithProfileRequest = CreateAgentRequest & { initialRole?: string };

export function createAgentWithProfile(request: CreateAgentWithProfileRequest, agents: Pick<AgentManager, 'createAgent' | 'deleteAgent'>,
  workspace: (agentId: string) => string): Agent {
  const { initialRole, ...metadata } = request;
  if (initialRole !== undefined && (typeof initialRole !== 'string' || !initialRole.trim()
    || initialRole.length > DistillationLimits.Goal + DistillationLimits.TaskPlan + 1000
    || initialRole.includes(AGENTS_MANAGED_MARKER) || initialRole.includes('\0'))) {
    throw new Error('Invalid initial agent profile');
  }
  const agent = agents.createAgent(metadata);
  if (initialRole === undefined) return agent;
  try {
    const rolePath = path.join(workspace(agent.id), ProfileFile.Agents);
    assertSafePath(rolePath);
    if (fs.existsSync(rolePath)) throw new Error('Initial agent profile already exists');
    writeProfileText(rolePath, `${initialRole.trim()}\n`);
    return agent;
  } catch (error) {
    try { agents.deleteAgent(agent.id); }
    catch (cleanupError) { console.error('[Agents] Could not roll back profile creation', cleanupError); }
    throw error;
  }
}
