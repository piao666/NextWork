import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { markdownText } from '../artifacts';

type Skill = ExtractionV13['skills'][number];

export const partialExperiencePolicy = `# 不完整经验处理
口语经验不要求先变成完整制度才能创建。允许在原意和证据范围内整理动作、条件、答复和升级要求；“一般”“这种事”“第二天下午”等限定不得被删掉或擅自解释为所有场景、具体时刻、工作日或审批权限。能确定的内容保留，不能确定的内容保持 null/空数组，不为满足模板编造步骤、输出或适用范围。
仅缺少输出形式时，outputs 可以为空，不影响已有有据步骤的使用。缺少名称、描述/适用范围或执行步骤时，保留技能中已有经验、限制、条件和证据，由平台标为待补充能力而非可执行技能；不因此拒绝整个分身创建，也不要删除已有经验来消除缺项。
混合资料逐条判断：宽泛态度要求不是与具体操作规范相冲突的规则，也不能覆盖或削弱明确的条件、时限、动作、渠道和升级对象。不要因为一份资料模糊而把其他明确资料一并降级。按真实正文和岗位目标判断，不依据文件名、上传顺序或关键词决定可信度。
明确的短规则可直接写入 agents.rules，升级要求可写入 agents.escalate，不要求每条规则生成独立 Skill；宽泛态度仅按其原意保留为原则，不扩写成操作规范。即使 skills 为空，有据岗位规则仍可发布并在其原有适用范围内使用。agents.mission.responsible 应保留表单岗位目标，不能因资料缺少岗位描述而清空。
资料覆盖与技能完整性分开判断：缺少技能字段不代表对应规则无法回答。已知规则保留原条件；未覆盖的问题明确说明，未知细节不从岗位名称或常识补齐；同一请求部分已知、部分未知时分别说明，不要求补齐全部业务知识才能发布。回答规则不代表已完成实际操作或获得执行授权。`;

export function missingSkillFields(skill: Skill): string[] {
  return [!skill.name ? '名称' : '', !(skill.description || skill.scope.applies) ? '描述或适用范围' : '',
    !skill.steps.length ? '执行步骤' : ''].filter(Boolean);
}

export function isExecutableSkill(skill: Skill): boolean {
  return missingSkillFields(skill).length === 0;
}

export function pendingSkillName(skill: Skill): string {
  return skill.name?.value ?? `经验 ${skill.id}`;
}

export function renderPendingSkills(skills: Skill[]): string[] {
  const pending = skills.filter(skill => !isExecutableSkill(skill));
  if (!pending.length) return [];
  return ['', '## 待补充经验（未启用为执行技能）',
    '以下内容保留已有经验与证据，但不代表完整业务流程。已有明确规则可在原有条件下回答，未覆盖的内容或不明的适用条件应说明并询问；不得把模糊表述变成确定性承诺，不得把片段经验当成完整技能直接执行。已有禁止、授权和升级边界仍须遵守。',
    ...pending.flatMap(skill => {
      const entries: string[] = [];
      const collect = (item: unknown, location: string): void => {
        if (!item || typeof item !== 'object') return;
        if (Array.isArray(item)) { item.forEach((entry, index) => collect(entry, `${location}[${index + 1}]`)); return; }
        const record = item as Record<string, unknown>;
        const text = record.value ?? record.action ?? record.text ?? record.file;
        if (typeof text === 'string' && typeof record.evidence === 'string') {
          entries.push(`- ${markdownText(location)}：${markdownText(text)}（证据：${markdownText(record.evidence)}）`);
          return;
        }
        for (const [key, value] of Object.entries(record)) collect(value, location ? `${location}.${key}` : key);
      };
      collect(skill, '');
      return ['', `### ${markdownText(pendingSkillName(skill))}`, `待补充：${missingSkillFields(skill).join('、')}。`, ...entries];
    })];
}
