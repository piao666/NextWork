import fs from 'node:fs';
import path from 'node:path';

import { DistillationErrorCode, PROFILE_FILES, ProfileFile } from '../../shared/agentDistillation/contracts';
import type { AgentManager } from '../agentManager';
import { checkCancelled, DistillationError } from './errors';
import { type AgentProfileService,composeAgentsContent, editableAgentsContent } from './profileService';
import { assertSafePath, writeProfileText } from './safeFiles';
import type { DistillationStore, StoredJob } from './store';
import { copySkillAssets } from './v13/assets';

interface PublicationDependencies {
  agents: Pick<AgentManager, 'getAgent' | 'createAgent' | 'updateAgent'>;
  owner: () => string;
  workspace: (agentId: string) => string;
  skillRoot: string;
  sourceRoot?: string;
  defaultModel: () => string;
  sync: () => Promise<{ success: boolean }>;
  transaction: (operation: () => void) => void;
  profiles: Pick<AgentProfileService, 'read'>;
  store: Pick<DistillationStore, 'save' | 'saveProfile'>;
}

export async function publishDistillation(stored: StoredJob, signal: AbortSignal, deps: PublicationDependencies): Promise<void> {
  const assertActive = () => {
    checkCancelled(signal);
    if (stored.owner !== deps.owner()) throw new DistillationError(DistillationErrorCode.AccountChanged);
  };
  assertActive();
  if (stored.published) return;
  const artifacts = stored.artifacts!;
  const existing = deps.agents.getAgent(stored.job.agentId);
  if (existing && !stored.publicationPending) throw new DistillationError(DistillationErrorCode.Conflict);
  const workspace = deps.workspace(stored.job.agentId);
  const entries = [
    ...PROFILE_FILES.map(file => ({ filePath: path.join(workspace, file), content: artifacts.files[file], agents: file === ProfileFile.Agents })),
    ...artifacts.skills.map(skill => ({ filePath: path.join(deps.skillRoot, skill.id, 'SKILL.md'), content: skill.content, agents: false })),
  ];
  for (const entry of entries) {
    assertSafePath(entry.filePath);
    if (fs.existsSync(entry.filePath)) {
      const previous = fs.readFileSync(entry.filePath, 'utf8');
      const current = entry.agents ? editableAgentsContent(previous) : previous;
      if (current.trimEnd() !== entry.content.trimEnd()) throw new DistillationError(DistillationErrorCode.Conflict);
      if (entry.agents) entry.content = composeAgentsContent(entry.content, previous);
    }
  }
  if (existing && (existing.name !== stored.input.name || existing.description !== stored.input.goal
    || existing.systemPrompt !== artifacts.files[ProfileFile.Soul].trim()
    || existing.identity !== artifacts.files[ProfileFile.Identity].trim()
    || JSON.stringify([...(existing.skillIds ?? [])].sort()) !== JSON.stringify([...new Set([...stored.input.skillIds, ...artifacts.skills.map(skill => skill.id)])].sort())
    || JSON.stringify([...(existing.subagentAllowAgentIds ?? [])].sort()) !== JSON.stringify([...new Set(stored.input.collaboratorAgentIds)].sort()))) {
    throw new DistillationError(DistillationErrorCode.Conflict);
  }
  stored.publicationPending = true;
  deps.store.save(stored);
  const create = {
    id: stored.job.agentId, name: stored.input.name, description: stored.input.goal,
    systemPrompt: artifacts.files[ProfileFile.Soul].trim(), identity: artifacts.files[ProfileFile.Identity].trim(),
    model: stored.runtimeModel ?? deps.defaultModel(), icon: stored.input.icon,
    skillIds: [...new Set([...stored.input.skillIds, ...artifacts.skills.map(skill => skill.id)])],
    subagentAllowAgentIds: stored.input.collaboratorAgentIds,
    dialogMainTitle: stored.input.name, dialogSubTitle: stored.input.goal,
  };
  deps.transaction(() => {
    if (!existing) deps.agents.createAgent(create);
    deps.agents.updateAgent(stored.job.agentId, { enabled: false });
  });
  try {
    for (const entry of entries) writeProfileText(entry.filePath, entry.content);
    for (const skill of artifacts.skills) {
      if (skill.assets?.length && !deps.sourceRoot) throw new DistillationError(DistillationErrorCode.PublishFailed);
      if (deps.sourceRoot) copySkillAssets(skill, stored.job.files, deps.sourceRoot, path.join(deps.skillRoot, skill.id));
    }
    assertActive();
    deps.agents.updateAgent(stored.job.agentId, { enabled: true });
    if (!(await deps.sync()).success) throw new DistillationError(DistillationErrorCode.PublishFailed);
    assertActive();
    const profile = deps.profiles.read(stored.job.agentId);
    if (PROFILE_FILES.some(file => profile.files[file].trim() !== artifacts.files[file].trim())) throw new DistillationError(DistillationErrorCode.PublishFailed);
    deps.transaction(() => {
      deps.store.saveProfile(profile.agentId, profile.revision, {
        profile, input: stored.input, candidates: stored.candidates, accepted: stored.accepted,
        quarantined: stored.quarantined, promptVersion: stored.job.promptVersion, model: stored.job.model, v13: stored.v13,
      });
      stored.published = true;
      stored.publicationPending = false;
      deps.store.save(stored);
    });
  } catch (error) {
    deps.agents.updateAgent(stored.job.agentId, { enabled: false });
    await deps.sync().catch(() => ({ success: false }));
    throw error;
  }
}
