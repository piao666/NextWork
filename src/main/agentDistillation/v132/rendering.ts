import crypto from 'node:crypto';

import { DistillationErrorCode, DistillationStage, ProfileFile } from '../../../shared/agentDistillation/contracts';
import { ExtractionKey, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { RenderingContract } from '../../../shared/agentDistillation/v132';
import { validateArtifacts } from '../artifacts';
import { checkCancelled, DistillationError } from '../errors';
import type { GenerateText } from '../generation';
import { isTransientModelError } from '../modelRetry';
import { skillInstructionsPolicy } from '../skillInstructions';
import type { StoredJob } from '../store';
import { agentsFactRepairPolicy } from '../v13/agentsFactRepair';
import type { EvidenceInput } from '../v13/evidence';
import { PromptOutputFormat, runInPairs, runPrompt, type ValidationFeedback } from '../v13/model';
import type { V13Checkpoint } from '../v13/pipeline';
import { isExecutableSkill } from '../v131/partialSkills';
import { resolvedRoleContext, v140RenderingCompatibility } from '../v140/compatibility';
import { agentsFactRenderingInstructions, agentsPresentationInstructions, agentsPresentationPolicy, presentAgentsProfile } from './agentsPresentation';
import { renderingCompatibility } from './compatibility';
import { renderV132Fallback } from './fallback';
import { retainsResolvedSkillContent, skillContentInstructions, skillContentPolicy } from './skillContent';
import { skillNamingInstructions, skillNamingPolicy } from './skillNaming';
import { skillResourcePolicy } from './skillResources';
import { normalizeV132Routing, validateV132Profile, validateV132Skill } from './validation';

const renderingPolicy = 'engineer-render-v132-final-v1';
const profileFiles = {
  [ExtractionKey.Identity]: ProfileFile.Identity, [ExtractionKey.Soul]: ProfileFile.Soul,
  [ExtractionKey.User]: ProfileFile.User, [ExtractionKey.Agents]: ProfileFile.Agents,
} as const;

export async function renderV132Artifacts(options: {
  extraction: ExtractionV13; stored: StoredJob; state: V13Checkpoint; sources: EvidenceInput[];
  generate: GenerateText; signal: AbortSignal; save: () => void; assertActive: () => void;
  stage: (stage: DistillationStage, completed?: number, total?: number) => void;
  onValidationError: (feedback: ValidationFeedback) => void;
}): Promise<void> {
  const { extraction, stored, state, sources, signal, save, assertActive, stage } = options;
  const prompts = stored.prompts.v13!;
  const allowCompletion = prompts.renderingContract === RenderingContract.V140;
  const compatibility = allowCompletion ? v140RenderingCompatibility : renderingCompatibility;
  const roleContext = allowCompletion ? resolvedRoleContext(extraction) : undefined;
  const validateProfile = (file: ProfileFile, text: string) => validateV132Profile(file, text, extraction, allowCompletion);
  const fallback = renderV132Fallback(extraction, stored.job.agentId, sources, stored.job.files);
  const skills = extraction.skills.filter(isExecutableSkill);
  const mapping = skills.map((skill, index) => ({ extractionId: skill.id, id: fallback.skills[index].id,
    name: fallback.skills[index].id, displayName: fallback.skills[index].name, excludes: skill.scope.excludes?.value }));
  const ids = new Map(mapping.map(skill => [skill.extractionId, skill.id]));
  const agents = structuredClone(extraction.agents);
  for (const task of agents.mission.tasks) task.skill_id = task.skill_id ? ids.get(task.skill_id) ?? null : null;
  for (const route of agents.routing) route.skill_id = route.skill_id ? ids.get(route.skill_id) ?? null : null;
  const fingerprint = `${renderingPolicy}:${crypto.createHash('sha256').update(JSON.stringify({
    prompts: prompts.render, compatibility, roleContext, skillContentPolicy, skillNamingPolicy, skillResourcePolicy, skillInstructionsPolicy, agentsPresentationPolicy, agentsFactRepairPolicy, extraction, mapping,
    files: stored.job.files.map(file => ({ id: file.id, name: file.name, hash: file.hash, excluded: file.excluded, errorCode: file.errorCode })),
    context: [stored.input.name, stored.input.goal, stored.input.taskPlan],
  })).digest('hex')}`;
  if (state.renderingRequestPolicy !== fingerprint) {
    state.profiles = {};
    state.skills = {};
    state.renderFallbacks = [];
    state.profileFactRepairs = [];
    state.renderingRequestPolicy = fingerprint;
    save();
  }
  const total = 4 + skills.length;
  const progress = () => stage(DistillationStage.Render, Object.keys(state.profiles).length + Object.keys(state.skills).length, total);
  const render = async <Result>(key: ExtractionKey, variables: Record<string, unknown>, validate: (text: string) => Result, safeFallback: Result, target: string): Promise<Result> => {
    try {
      return await runPrompt({ generate: request => options.generate({ ...request, stage: DistillationStage.Render }), signal,
        prompt: `${prompts.render[key]}\n\n${compatibility}${key === ExtractionKey.Skills ? `\n${skillContentInstructions}` : ''}${key === ExtractionKey.Agents ? `\n${agentsPresentationInstructions}\n${agentsFactRenderingInstructions}` : ''}${key === ExtractionKey.Skills || key === ExtractionKey.Agents ? `\n${skillNamingInstructions}` : ''}`, outputFormat: PromptOutputFormat.Markdown,
        attempts: allowCompletion && key === ExtractionKey.Agents ? 2 : 1, onValidationError: options.onValidationError,
        variables: { 数字分身名称: stored.input.name, 希望帮你做什么: stored.input.goal, 任务安排: stored.input.taskPlan,
          Nextwork用户信息: {}, 上传经验资料: [], 文件数据: [], 已启用Skill清单: mapping, 技能标识表: mapping,
          renderTarget: target, ...(roleContext ? { 岗位与协作语境: roleContext } : {}), ...variables }, validate });
    } catch (error) {
      checkCancelled(signal);
      assertActive();
      const transientSkillFailure = key === ExtractionKey.Skills && isTransientModelError(error);
      if (!transientSkillFailure && (!(error instanceof DistillationError) || error.code !== DistillationErrorCode.InvalidOutput)) throw error;
      state.renderFallbacks = [...new Set([...(state.renderFallbacks ?? []), target])];
      console.warn(`[Distillation] Renderer ${transientSkillFailure ? 'transport' : 'format'} fallback job=${stored.job.id} target=${target}; using validated resolved content`, error);
      return safeFallback;
    }
  };
  progress();
  const profileKeys = Object.keys(profileFiles) as Array<keyof typeof profileFiles>;
  await runInPairs([...profileKeys, ...skills.map(skill => skill.id)], async key => {
    assertActive();
    if (Object.prototype.hasOwnProperty.call(profileFiles, key)) {
      const profileKey = key as keyof typeof profileFiles;
      const file = profileFiles[profileKey];
      if (state.profiles[file]) return;
      const slice = profileKey === ExtractionKey.Agents ? agents : extraction[profileKey];
      const safe = validateProfile(file, fallback.files[file]);
      const result = await render(profileKey, { [`${profileKey}_extract_slice`]: { [profileKey]: slice } },
        text => validateProfile(file, file === ProfileFile.Agents ? normalizeV132Routing(text, mapping) : text), safe, file);
      assertActive();
      state.profiles[file] = file === ProfileFile.Agents
        ? validateProfile(file, presentAgentsProfile(result, extraction.agents, mapping, allowCompletion)) : result;
    } else {
      if (state.skills[key]) return;
      const index = skills.findIndex(skill => skill.id === key);
      const target = fallback.skills[index];
      const safe = validateV132Skill(target.content, target);
      if (target.instructionGuide) {
        state.skills[key] = safe;
        save();
        progress();
        return;
      }
      const result = await render(ExtractionKey.Skills, { skill_extract_slice: skills[index], 分配的技能标识: target.id,
        文件数据: target.assets ?? [], 附件映射: (target.assets ?? []).map(asset => ({
          原文件名: asset.sourceName ?? asset.name, 路径: `{baseDir}/assets/${asset.name}`,
        })) }, text => validateV132Skill(text, target), safe, key);
      assertActive();
      if (retainsResolvedSkillContent(result.content, skills[index])) {
        state.skills[key] = result;
      } else {
        state.skills[key] = validateV132Skill(safe.content, { ...safe, nameEn: result.nameEn });
        state.renderFallbacks = [...new Set([...(state.renderFallbacks ?? []), key])];
        console.warn(`[Distillation] Renderer omitted or rewrote resolved skill clauses job=${stored.job.id} target=${key}; preserving resolved content locally`);
      }
    }
    save();
    progress();
  });
  validateArtifacts({ files: state.profiles as Record<ProfileFile, string>, skills: skills.map(skill => state.skills[skill.id]) });
}
