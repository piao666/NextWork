import { ConflictKind, type ExtractionConflict, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { isExecutableSkill, pendingSkillName } from '../v131/partialSkills';

const guardPrefix = '- [A-COVERAGE-01]';

export const coveragePolicy = `# 资料覆盖与未配置能力处理策略 v2
平台允许发布部分有依据的能力。pendingTasks 表示尚无完整可执行技能的任务，不是已完成技能，也不是新增业务事实；不代表这些任务的资料完全未覆盖。
对这些任务保留任务名称、null 引用和证据，不创建虚构 Skill，不删除岗位目标。仅有未配置能力本身不构成阻止整个分身发布的业务矛盾。
平台会在最终 AGENTS.md 的任务路由写入 coverageGuard：按问题逐项区分有据规则和未覆盖内容。已有明确规则可保留原条件回答，无需为回答规则强造独立技能；未覆盖的细节或不明的适用条件才需说明并询问。部分已知、部分未知应分开回答，不以未配置技能为由拒答已有规则。回答规则不等于获得操作权限，不能给出无依据的价格、业务结论、审批承诺或执行动作，不能借用其他技能绕过此限制。
自动处理时，对 deferredConflicts 中的未覆盖项使用 keep；复核时，按“保留任务但未启用能力”检查，不要求补出独立技能。历史 analysis 中仅因这些缺项标为 unresolved，不代表还存在业务矛盾。
该策略只替代“每个使命任务必须有独立 Skill”的要求，不覆盖其他检查。必须逐条检查真实资料矛盾、权限、禁止事项、证据及分类；无法确定安全口径仍不得通过。`;

export function pendingTasks(extraction: ExtractionV13, includePartialSkills = false): string[] {
  const partialSkills = includePartialSkills ? extraction.skills.filter(skill => !isExecutableSkill(skill)) : [];
  return [...new Set([...extraction.agents.mission.tasks.filter(task => task.skill_id === null
    || partialSkills.some(skill => skill.id === task.skill_id)).map(task => task.name),
  ...partialSkills.filter(skill => !extraction.agents.mission.tasks.some(task => task.skill_id === skill.id || task.name === skill.name?.value)).map(pendingSkillName)])];
}

export function deferredConflicts(extraction: ExtractionV13, conflicts: ExtractionConflict[]): number[] {
  return conflicts.flatMap((conflict, index) => {
    if (conflict.type !== ConflictKind.Uncovered || conflict.in.length !== 2 || !conflict.in.includes('skills')) return [];
    const location = conflict.in.find(item => item !== 'skills')!;
    const match = /^agents\.mission\.tasks\[(\d+)\](?:\.skill_id)?$/.exec(location);
    const task = match ? extraction.agents.mission.tasks[Number(match[1])] : undefined;
    return task?.skill_id === null && task.evidence ? [index] : [];
  });
}

export function coverageGuard(tasks: string[]): string {
  const names = tasks.map(name => JSON.stringify(name).replace(/[<>`*_[\]#|]/g, character => `&#${character.charCodeAt(0)};`)).join('、');
  const pending = tasks.length ? `${names} 尚未配置可执行技能，属于待补充能力，但其中有据规则仍可回答；不得把待补充经验当成完整流程直接执行。` : '';
  return `${guardPrefix} 资料覆盖与执行边界：按问题逐项判断，不把“未配置技能”等同于“资料未覆盖”。本手册、已配置技能和已提炼经验中有依据的规则可以按原有适用范围回答，保留条件、时限、渠道、禁止和授权要求；问题未被现有资料覆盖时明确说明未覆盖，适用条件不明时说明缺少的条件并询问或请求已确认规则。同一问题部分已知、部分未知时，分别说明已知规则和待确认内容，不把整项任务判为无法回答。${pending}不得用岗位名称、通用常识或其他岗位经验补齐未提供的业务事实，不得提供无依据的价格、确定性业务结论、审批承诺或执行操作，也不得借用其他技能绕过此限制。回答已有规则不代表已完成实际操作或获得执行授权。已有禁止、授权和升级规则继续适用。`;
}

export function withCoverageGuard(profile: string, tasks: string[]): string {
  const guard = coverageGuard(tasks);
  const heading = '## 任务路由\n';
  if (!profile.includes(heading)) throw new Error('Coverage guard requires the task routing section');
  const clean = profile.split('\n').filter(line => !line.startsWith(guardPrefix)).join('\n');
  return clean.replace(/^## 任务路由\n\n*/m, `${heading}\n${guard}\n`);
}
