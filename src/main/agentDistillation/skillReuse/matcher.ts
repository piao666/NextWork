import { z } from 'zod';

import { type SkillReuseMatch } from '../../../shared/agentDistillation/skillReuse';
import type { GenerateText } from '../generation';
import { resolvedSkillContent } from '../skillInstructions';
import type { StoredJob } from '../store';
import { assessedReuseMode, numberedReuseSources, reuseAssessmentSchema, reuseMatchingBoundary, reuseSourceText, reuseVerificationPrompt } from './assessment';
import { capabilityExcerpt, rankReusableSkills, type ReusableSkill } from './catalog';

export { reuseVerificationPrompt } from './assessment';

const MatchLimits = { Candidates: 4, DurationMs: 90000, Requirements: 24000, Skill: 24000, Task: 3000, Tasks: 16000 } as const;

function parseObject(output: string): unknown {
  const content = output.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(content); }
  catch { return undefined; }
}

export function matchingRequirements(stored: StoredJob): string {
  return [`名称：${stored.input.name}`, `目标：${stored.input.goal}`, `任务安排：${stored.input.taskPlan}`,
    ...Object.entries(stored.input.initialProfile ?? {}).map(([name, value]) => `原始设定 ${name}:\n${value}`),
    ...Object.entries(stored.artifacts?.files ?? {}).map(([name, value]) => `已验证设定 ${name}:\n${value}`)].join('\n\n');
}

export async function matchReusableSkills(options: {
  stored: StoredJob; skills: ReusableSkill[]; generate: GenerateText; signal: AbortSignal;
}): Promise<{ matches: SkillReuseMatch[]; completeTaskIds: string[]; deferred: boolean }> {
  const { stored, skills, generate } = options;
  const timeout = AbortSignal.timeout(MatchLimits.DurationMs);
  const signal = AbortSignal.any([options.signal, timeout]);
  const requirements = matchingRequirements(stored);
  const ranked = rankReusableSkills(skills, requirements, stored.input.skillIds);
  if (!ranked.length) return { matches: [], completeTaskIds: [], deferred: false };
  const fullRequirements = requirements.length <= MatchLimits.Requirements;
  const requirementText = fullRequirements ? requirements : capabilityExcerpt(requirements, stored.input.goal, MatchLimits.Requirements);
  const requirementSources = numberedReuseSources(requirementText);
  let taskBudget = MatchLimits.Tasks;
  const tasks = (stored.artifacts?.skills ?? []).map((skill, index) => {
    const content = resolvedSkillContent(skill);
    const limit = Math.min(MatchLimits.Task, taskBudget);
    const excerpt = capabilityExcerpt(content, requirements, limit);
    taskBudget -= excerpt.length;
    return { id: index + 1, name: skill.name, content: excerpt, complete: content.length <= limit,
      hasPrivateMaterials: Boolean(skill.knowledge || skill.assets?.length) };
  });
  const completeTaskIds = tasks.filter(task => task.complete && !task.hasPrivateMaterials && !stored.accepted?.length)
    .map(task => stored.artifacts!.skills[task.id - 1].id);
  let selected = ranked.slice(0, MatchLimits.Candidates);
  let deferred = false;
  if (ranked.length > MatchLimits.Candidates) {
    try {
      const output = await generate({ system: `${reuseMatchingBoundary} 从候选目录选择最多4个最可能提供必要能力的技能，跨语言、按任务语义匹配，不局限名称。部分覆盖、需要授权或配置默认值也应进入候选，详细兼容性在后续核验。选择完成必要任务所需的最少技能，同一能力多个候选优先选择最适用的一个，只有互补任务才同时选择多个。摘要来自技能正文，只是候选发现。只返回JSON {"ids":["候选中的真实ID"]}，没有合适候选返回空数组。`,
        input: JSON.stringify({ requirements: capabilityExcerpt(requirements, stored.input.goal, 6000), candidates: ranked.map(skill => ({
          id: skill.id, name: skill.name, description: skill.description.slice(0, 240),
          capabilities: capabilityExcerpt(skill.content, requirements, 400),
        })) }), signal, maxOutputTokens: 600 });
      const parsed = z.object({ ids: z.array(z.string()).max(MatchLimits.Candidates) }).safeParse(parseObject(output));
      if (parsed.success) {
        const ids = [...new Set(parsed.data.ids)];
        if (ids.every(id => ranked.some(skill => skill.id === id))) selected = ids.map(id => ranked.find(skill => skill.id === id)!);
        else deferred = true;
      } else deferred = true;
    } catch { deferred = true; }
  }
  const matches: SkillReuseMatch[] = [];
  for (let offset = 0; offset < selected.length && !signal.aborted; offset += 2) {
    await Promise.all(selected.slice(offset, offset + 2).map(async skill => {
      try {
        const complete = skill.content.length <= MatchLimits.Skill;
        const content = complete ? skill.content : capabilityExcerpt(skill.content, requirements, MatchLimits.Skill);
        const skillSources = numberedReuseSources(content);
        const output = await generate({ system: reuseVerificationPrompt,
          input: JSON.stringify({ requirements: requirementSources, requirementsComplete: fullRequirements, tasks,
            skill: { id: skill.id, name: skill.name, sources: skillSources, complete } }), signal, maxOutputTokens: 1800 });
        const envelope = z.object({ match: z.unknown().nullable() }).safeParse(parseObject(output));
        if (envelope.success && envelope.data.match === null) return;
        const parsed = reuseAssessmentSchema.safeParse(envelope.success ? envelope.data.match : undefined);
        if (!parsed.success) {
          deferred = true;
          console.warn('[DistillationSkillReuse] Invalid candidate assessment', { jobId: stored.job.id, skillId: skill.id,
            issues: parsed.error.issues.map(issue => ({ path: issue.path.join('.'), code: issue.code })) });
          return;
        }
        const match = parsed.data;
        const evidenceQuote = reuseSourceText(skillSources, match.compatibility.evidenceIds);
        if (!reuseSourceText(requirementSources, match.requirementIds) || !reuseSourceText(skillSources, match.capabilityIds) || !evidenceQuote
          || match.taskIds.some(id => !tasks.some(task => task.id === id))) {
          deferred = true;
          console.warn('[DistillationSkillReuse] Ungrounded candidate assessment', { jobId: stored.job.id, skillId: skill.id });
          return;
        }
        const mode = assessedReuseMode(match, complete && fullRequirements);
        console.log('[DistillationSkillReuse] Candidate assessed', { jobId: stored.job.id, skillId: skill.id,
          compatibility: match.compatibility.status, coverage: match.coverage, mode, checks: match.prerequisites.length });
        matches.push({ id: skill.id, name: skill.name, hash: skill.hash, version: skill.version,
          mode, compatibility: { status: match.compatibility.status, reason: match.compatibility.reason, evidenceQuote },
          coverage: match.coverage, taskIds: [...new Set(match.taskIds)].map(id => stored.artifacts!.skills[id - 1].id), reason: `${match.reason}；${match.compatibility.reason}`,
          prerequisites: [...new Set(match.prerequisites)] });
      } catch { deferred = true; }
    }));
  }
  return { matches: matches.sort((left, right) => left.id.localeCompare(right.id)), completeTaskIds,
    deferred: deferred || signal.aborted || !fullRequirements || (!matches.length && skills.length > ranked.length) };
}
