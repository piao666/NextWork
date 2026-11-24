import fs from 'node:fs';
import path from 'node:path';

import { DistillationErrorCode, DistillationWorkflow, initialProfileSchema, PROFILE_FILES, ProfileFile } from '../../shared/agentDistillation/contracts';
import type { AgentManager } from '../agentManager';
import type { BindCreatedAgent } from '../im/agentCreationBindings';
import { checkCancelled, DistillationError } from './errors';
import { knowledgeFiles, validateKnowledgeSources, verifyKnowledgeFiles } from './knowledgeReferences';
import { type AgentProfileService,composeAgentsContent, editableAgentsContent } from './profileService';
import { assertSafePath, writeProfileText } from './safeFiles';
import { publicationSkillIds, publicationSkills } from './skillReuse/service';
import { skillReuseWorkspaceFiles } from './skillReuse/workspace';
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
  bindIM?: BindCreatedAgent;
  verifyReuse?: () => Promise<void>;
}

export async function publishDistillation(stored: StoredJob, signal: AbortSignal, deps: PublicationDependencies): Promise<void> {
  const assertActive = () => {
    checkCancelled(signal);
    if (stored.owner !== deps.owner()) throw new DistillationError(DistillationErrorCode.AccountChanged);
  };
  assertActive();
  if (stored.published) return;
  await deps.verifyReuse?.();
  assertActive();
  const artifacts = stored.artifacts!;
  const skills = publicationSkills(stored);
  const skillIds = publicationSkillIds(stored);
  validateKnowledgeSources(stored, deps.sourceRoot);
  const files = { ...artifacts.files };
  const initialProfile = initialProfileSchema.parse(stored.input.initialProfile ?? {});
  for (const file of PROFILE_FILES) {
    const content = initialProfile[file];
    if (content !== undefined && stored.workflow !== DistillationWorkflow.BaseThenExperience) files[file] = content;
  }
  if (stored.input.imBindings?.length && !deps.bindIM) throw new DistillationError(DistillationErrorCode.PublishFailed);
  const existing = deps.agents.getAgent(stored.job.agentId);
  if (existing && !stored.publicationPending) throw new DistillationError(DistillationErrorCode.Conflict);
  const workspace = deps.workspace(stored.job.agentId);
  const entries = [
    ...PROFILE_FILES.map(file => ({ filePath: path.join(workspace, file), content: files[file], agents: file === ProfileFile.Agents, exact: false })),
    ...skills.map(skill => ({ filePath: path.join(deps.skillRoot, skill.id, 'SKILL.md'), content: skill.content, agents: false, exact: false })),
    ...skills.flatMap(skill => knowledgeFiles(stored, skill).map(file => ({ filePath: path.join(deps.skillRoot, skill.id, file.name), content: file.content, agents: false, exact: true }))),
    ...skillReuseWorkspaceFiles(stored).map(file => ({ filePath: path.join(workspace, file.name), content: file.content, agents: false, exact: true })),
  ];
  for (const entry of entries) {
    assertSafePath(entry.filePath);
    if (fs.existsSync(entry.filePath)) {
      const previous = fs.readFileSync(entry.filePath, 'utf8');
      const current = entry.agents ? editableAgentsContent(previous) : previous;
      if (entry.exact ? current !== entry.content : current.trimEnd() !== entry.content.trimEnd()) throw new DistillationError(DistillationErrorCode.Conflict);
      if (entry.agents) entry.content = composeAgentsContent(entry.content, previous);
    }
  }
  if (existing && (existing.name !== stored.input.name || existing.description !== stored.input.goal
    || existing.systemPrompt !== files[ProfileFile.Soul].trim()
    || existing.identity !== files[ProfileFile.Identity].trim()
    || JSON.stringify([...(existing.skillIds ?? [])].sort()) !== JSON.stringify([...skillIds].sort())
    || JSON.stringify([...(existing.subagentAllowAgentIds ?? [])].sort()) !== JSON.stringify([...new Set(stored.input.collaboratorAgentIds)].sort()))) {
    throw new DistillationError(DistillationErrorCode.Conflict);
  }
  stored.publicationPending = true;
  deps.store.save(stored);
  const create = {
    id: stored.job.agentId, name: stored.input.name, description: stored.input.goal,
    systemPrompt: files[ProfileFile.Soul].trim(), identity: files[ProfileFile.Identity].trim(),
    // 孪生 agent 的默认模型：用户在蒸馏弹窗里没选（Auto）时落平台默认模型，
    // **不落空串**。
    //
    // 与 `AgentManager.createAgent` 的 2026-10-26 之四纪律（非主 agent 空 =
    // 跟随 auto）不冲突 —— 这两条管的是不同场景：
    //   · 之四纪律管「用户手拨 auto 的员工」：空值本身是有意义的状态（跟随
    //     复杂度升降档），不能替他填一个具体模型，那等于伪造一次用户选择。
    //   · 孪生 agent 是蒸馏任务**发布出来的产物**，这一轮蒸馏早已用
    //     `runtimeModel = input.model || deps.runtimeModel?.()` 跑完（service.ts:61），
    //     也就是说「没选」在产品语义上已经解析成了「平台默认模型」。落库的模型
    //     必须与它实际跑的那个模型一致。
    // 漏掉这一行的后果（1112 霍佳彤当场指出的源头）：`agents.model` 落空串 →
    // app 侧 `resolveCurrentModelForSession` 返回 `''` → `turn.model=''` → 底部
    // 模型名只能等 chat.final 之后从 chat.history 事后回扫来补。那条兜底链三层
    // 补丁（1130 空值守卫 + 退避重试、1112 客户端重建补偿）全部是在擦这个源头。
    // 引擎侧 `buildAgentEntry` 对空 `agent.model` 本来就会回落到
    // `fallbackPrimaryModel` —— 引擎跑的不是空，只有 app 侧读的是空。
    model: stored.input.model || deps.defaultModel(), icon: stored.input.icon,
    skillIds,
    subagentAllowAgentIds: stored.input.collaboratorAgentIds,
    dialogMainTitle: stored.input.name, dialogSubTitle: stored.input.goal,
  };
  deps.transaction(() => {
    if (!existing) deps.agents.createAgent(create);
    deps.agents.updateAgent(stored.job.agentId, { enabled: false });
  });
  let rollbackBindings: (() => void) | undefined;
  try {
    for (const entry of entries) writeProfileText(entry.filePath, entry.content);
    for (const skill of skills) {
      if (skill.assets?.length && !deps.sourceRoot) throw new DistillationError(DistillationErrorCode.PublishFailed);
      if (deps.sourceRoot) copySkillAssets(skill, stored.job.files, deps.sourceRoot, path.join(deps.skillRoot, skill.id));
      verifyKnowledgeFiles(stored, skill, path.join(deps.skillRoot, skill.id));
    }
    assertActive();
    deps.agents.updateAgent(stored.job.agentId, { enabled: true });
    if (stored.input.imBindings?.length) rollbackBindings = deps.bindIM!(stored.job.agentId, stored.input.imBindings);
    if (!(await deps.sync()).success) throw new DistillationError(DistillationErrorCode.PublishFailed);
    await deps.verifyReuse?.();
    assertActive();
    for (const skill of skills) verifyKnowledgeFiles(stored, skill, path.join(deps.skillRoot, skill.id));
    const profile = deps.profiles.read(stored.job.agentId);
    if (PROFILE_FILES.some(file => profile.files[file].trim() !== files[file].trim())) throw new DistillationError(DistillationErrorCode.PublishFailed);
    deps.transaction(() => {
      deps.store.saveProfile(profile.agentId, profile.revision, {
        profile, input: stored.input, candidates: stored.candidates, accepted: stored.accepted,
        quarantined: stored.quarantined, promptVersion: stored.job.promptVersion, model: stored.job.model, v13: stored.v13, skillReuse: stored.skillReuse,
      });
      stored.published = true;
      stored.publicationPending = false;
      deps.store.save(stored);
    });
  } catch (error) {
    try { rollbackBindings?.(); }
    catch (cleanupError) { console.error('[Distillation] Could not restore IM bindings', cleanupError); }
    deps.agents.updateAgent(stored.job.agentId, { enabled: false });
    await deps.sync().catch(() => ({ success: false }));
    throw error;
  }
}
