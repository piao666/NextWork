import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { containsAgentsManagedMarker } from '../../../shared/agent/agentsMd';
import { DistillationLimits, initialIMBindingsSchema, type InitialProfile, initialProfileSchema, ProfileFile } from '../../../shared/agentDistillation/contracts';
import { assertSafePath, writeProfileText } from '../../agentDistillation/safeFiles';
import type { AgentManager } from '../../agentManager';
import type { Agent, CreateAgentRequest } from '../../coworkStore';
import type { BindCreatedAgent } from '../../im/agentCreationBindings';

export type CreateAgentWithProfileRequest = CreateAgentRequest & { initialRole?: string; initialProfile?: InitialProfile; imBindings?: string[] };

export function createAgentWithProfile(request: CreateAgentWithProfileRequest, agents: Pick<AgentManager, 'createAgent' | 'deleteAgent'>,
  workspace: (agentId: string) => string, bindIM?: BindCreatedAgent): Agent {
  const { initialRole, initialProfile, imBindings, ...metadata } = request;
  const profile = initialProfileSchema.parse(initialProfile ?? {});
  const bindings = initialIMBindingsSchema.parse(imBindings ?? []);
  if (bindings.length && !bindIM) throw new Error('IM binding is unavailable');
  if (initialRole !== undefined && (typeof initialRole !== 'string' || !initialRole.trim()
    || initialRole.length > DistillationLimits.Goal + DistillationLimits.TaskPlan + 1000
    || containsAgentsManagedMarker(initialRole) || initialRole.includes('\0'))) {
    throw new Error('Invalid initial agent profile');
  }
  const files = { ...(initialRole === undefined ? {} : { [ProfileFile.Agents]: initialRole }), ...profile };
  const agent = agents.createAgent({ ...metadata,
    id: metadata.id || randomUUID(),
    ...(profile[ProfileFile.Identity] !== undefined ? { identity: profile[ProfileFile.Identity].trim() } : {}),
    ...(profile[ProfileFile.Soul] !== undefined ? { systemPrompt: profile[ProfileFile.Soul].trim() } : {}),
  });
  const written: string[] = [];
  try {
    const entries = Object.entries(files).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const directory = entries.length ? workspace(agent.id) : '';
    for (const [file] of entries) {
      const filePath = path.join(directory, file);
      assertSafePath(filePath);
      if (fs.existsSync(filePath)) throw new Error(`Initial agent profile already exists: ${filePath}`);
    }
    for (const [file, content] of entries) {
      const filePath = path.join(directory, file);
      writeProfileText(filePath, `${content.trim()}\n`);
      written.push(filePath);
    }
    if (bindings.length) bindIM!(agent.id, bindings);
    return agent;
  } catch (error) {
    for (const filePath of written) {
      try { fs.unlinkSync(filePath); }
      catch (cleanupError) { console.error('[Agents] Could not roll back profile file', cleanupError); }
    }
    try { agents.deleteAgent(agent.id); }
    catch (cleanupError) { console.error('[Agents] Could not roll back profile creation', cleanupError); }
    throw error;
  }
}
