import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';

export const skillContentPolicy = 'resolved-skill-clauses-v2';
export const skillContentInstructions = '技能正文的完整说明、适用范围、输入、步骤、完成标准、输出与注意事项来自已裁决的字段；逐项保留原有条款文字，可以调整标题、列表和 Markdown 排版，不压缩、概括或改写业务内容。设备/商品/对象的名称及其分类对应关系、人员身份、数值、否定、例外都属于业务内容，不能以类别替代具体对象或省略适用人群。YAML description 仍最多160字符，只作为简短索引；切片中 description.value 的完整原文必须同时保留在正文的技能说明或适用范围中，不得仅放在会被截短的元信息里。原文在正文已经完整出现时无需重复，不补回已失效的旧版来源。';

export function retainsResolvedSkillContent(text: string, skill: ExtractionV13['skills'][number]): boolean {
  const normalize = (value: string): string => value.replace(/\\([\\`*_{}\[\]<>#])/g, '$1').replace(/\*\*|__|`/g, '').replace(/\s+/g, '');
  const body = normalize(text.replace(/^---\s*\n[\s\S]*?\n---\s*\n/, ''));
  const clauses = [skill.description?.value, skill.scope.applies?.value, skill.scope.excludes?.value,
    ...skill.inputs.map(item => item.value), ...skill.steps.map(item => item.action),
    ...skill.done_criteria.map(item => item.value), ...skill.outputs.map(item => item.value),
    ...skill.notes.map(item => item.value), ...skill.cross_task_candidates.map(item => item.text)];
  return clauses.every(clause => !clause || body.includes(normalize(clause)));
}
