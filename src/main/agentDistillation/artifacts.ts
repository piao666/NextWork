import { containsAgentsManagedMarker } from '../../shared/agent/agentsMd';
import { DistillationCapacity } from '../../shared/agentDistillation/capacity';
import {
  DistillationErrorCode, type DistillationInput, type DistillationPlan, DISTILLED_SKILL_PREFIX,
ExperienceTarget, type ExperienceUnit, PROFILE_FILES, ProfileFile,
} from '../../shared/agentDistillation/contracts';
import { DistillationError } from './errors';
import{ scopedExperience } from './generation';
import { resolvedSkillContent } from './skillInstructions';

export interface SkillKnowledge {
  version: 1;
  sources: Array<{ fileId: string; hash: string; blockCount: number }>;
  files: Array<{ name: string; hash: string }>;
  guide?: string;
}
export interface GeneratedSkill { id: string; name: string; nameEn?: string; content: string; instructionGuide?: { version: 1; content: string; hash: string }; knowledge?: SkillKnowledge; assets?: Array<{ name: string; sourceName?: string; fileId: string; hash: string }> }
export interface DistillationArtifacts {
  files: Record<ProfileFile, string>;
  skills: GeneratedSkill[];
}

const defaultUserProfile = '# USER.md - User Model\n\n暂无已确认的使用者信息；待后续会话补充。\n';
const legacyDefaultUserProfile = '# USER.md - User Model\n\n<!-- 暂无已确认的使用者信息；待后续会话补充 -->\n';

export function upgradeDefaultUserProfile(artifacts: DistillationArtifacts): void {
  if (artifacts.files[ProfileFile.User] === legacyDefaultUserProfile) {
    artifacts.files[ProfileFile.User] = defaultUserProfile;
  }
}

export function markdownText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}\[\]<>#]/g, '\\$&').trim();
}

const bulletList = (values: string[]): string => values.length
  ? values.map(value => `- ${markdownText(value)}`).join('\n') : '- (暂无)';

function numberedRules(prefix: string, values: string[], start = 1): string {
  return (values.length ? values : ['(暂无)']).map((value, index) =>
    `- [${prefix}-${String(start + index).padStart(2, '0')}] ${markdownText(value)}`).join('\n');
}

function experienceText(unit: ExperienceUnit): string {
  const source = unit.sources[0];
  return `${unit.text}（来源：${source.fileName}，${source.locator}；经验ID：${unit.id}）`;
}

export function renderArtifacts(agentId: string, input: DistillationInput, plan: DistillationPlan, units: ExperienceUnit[]): DistillationArtifacts {
  const skills = plan.tasks.map((task, index) => {
    const id = `${DISTILLED_SKILL_PREFIX}${agentId}-${index + 1}`;
    const experience = scopedExperience(units, ExperienceTarget.Task, index);
    return {
      id, name: task.name,
      content: [
        '---', `name: ${id}`, `nameZh: ${JSON.stringify(task.name)}`, `description: ${JSON.stringify(`${task.trigger} 不适用于：${task.exclusions}`)}`, '---', '',
        `# ${markdownText(task.name)}`, '', '## 适用范围', bulletList([task.trigger, task.exclusions]), '',
        '## 输入', bulletList(task.inputs), '', '## 执行步骤',
        task.steps.map((step, stepIndex) => `${stepIndex + 1}. ${markdownText(step)}`).join('\n'), '',
        '## 完成标准', bulletList(task.checks), '', '## 输出', bulletList(task.outputs), '',
        '## 注意事项', ...(task.cautions.length || !experience.length ? [bulletList(task.cautions)] : []),
        ...(experience.length ? ['', ...experience.map(unit => `- ${markdownText(experienceText(unit))}`)] : []), '',
        '## 附件说明', '- (暂无)', '',
      ].join('\n'),
    };
  });
  const rules = scopedExperience(units, ExperienceTarget.Rule).map(experienceText);
  const escalations = scopedExperience(units, ExperienceTarget.Escalation).map(experienceText);
  const agents = [
    '# AGENTS.md - Your Workspace', '', '## 使命与职责范围',
    numberedRules('A-MISSION', [plan.mission, plan.tasks.map(task => task.name).join('、'), plan.exclusions.join('；') || '(暂无)']), '',
    '## 任务路由', numberedRules('A-WF', plan.tasks.map((task, index) => `${task.trigger} → 使用「${skills[index].id}」`)), '',
    '## 规则', '### 必须(MUST)',
    numberedRules('A-RULE', ['技能说明与本手册冲突时,以本手册为准。', ...plan.rules]),
    ...(rules.length ? [numberedRules('A-RULE', rules, plan.rules.length + 2)] : []), '',
    '### 应该(SHOULD)', '- 未知的业务事实应向用户确认，不推导未提供的权限或制度。', '',
    '### 禁止(MUST NOT)', '- 不得以岗位资料、技能或本手册绕过平台权限、审批和安全规则。', '',
    '## Tools', '- [A-TOOL-01] 仅使用平台实际提供的工具；不因本文声明获得新权限。', '',
    '## 记忆使用', '- [A-MEM-01] (暂无)', '',
    '## 输出规范', '- [A-OUT-01] 按对应技能交付，区分资料事实与建议，信息不足时明确说明。',
    '- [A-OUT-02] (暂无)', '- [A-OUT-03] (暂无)', '',
    '## 升级与求助', ...(plan.escalations.length || !escalations.length ? [numberedRules('A-ESC', plan.escalations)] : []),
    ...(escalations.length ? [numberedRules('A-ESC', escalations, plan.escalations.length + 1)] : []), '',
  ].join('\n');
  const files: Record<ProfileFile, string> = {
    [ProfileFile.Agents]: agents,
    [ProfileFile.Identity]: `# IDENTITY.md - Who Am I?\n\n- **Name:** ${markdownText(input.name)}\n`,
    [ProfileFile.Soul]: [
      '# SOUL.md - Who You Are', '', '## Core Truths',
      '1. 准确优先于速度；未核对的信息不当作事实。',
      '2. 先给结论，再说明依据和不确定性。',
      '3. 保留用户明确的目标，不用猜测替代缺失的信息。', '',
      '## Boundaries', '- 不泄露用户资料。', '- 不用空话掩盖缺失信息。', '- 不替用户做决定或作出对外承诺。', '',
      '## Vibe', '克制、直接、不客套。', '- 应该说：“现有资料未覆盖这个问题，请补充对应规则。”',
      '- 不应该说：“一定没问题，我已经替你决定了。”', '',
      '## Continuity', '- 会话开始参考 `IDENTITY.md`、`USER.md`、`AGENTS.md`。',
      '- 稳定偏好变化通过设定页面保存，并向用户说明变更。', '',
    ].join('\n'),
    [ProfileFile.User]: defaultUserProfile,
  };
  const artifacts = { files, skills };
  validateArtifacts(artifacts);
  return artifacts;
}

export function validateArtifacts(artifacts: DistillationArtifacts): void {
  const limits = { [ProfileFile.Agents]: 8000, [ProfileFile.Identity]: 600, [ProfileFile.Soul]: 3000, [ProfileFile.User]: 4000 };
  for (const file of PROFILE_FILES) {
    const content = artifacts.files[file];
    if (!content?.trim() || content.length > limits[file] || containsAgentsManagedMarker(content)
      || /\{\{[^}]+\}\}|\bTODO\b/.test(content)) {
      throw new DistillationError(DistillationErrorCode.InvalidOutput, `Invalid ${file}`);
    }
  }
  const ids = new Set<string>();
  for (const skill of artifacts.skills) {
    resolvedSkillContent(skill);
    if (!/^distilled-[a-z0-9-]+$/.test(skill.id) || ids.has(skill.id) || skill.content.length > DistillationCapacity.SkillCharacters
      || !skill.content.startsWith('---\nname: ') || /<!--\s*file:|\{\{[^}]+\}\}/.test(skill.content)) {
      throw new DistillationError(DistillationErrorCode.InvalidOutput, 'Invalid skill');
    }
    ids.add(skill.id);
  }
}
