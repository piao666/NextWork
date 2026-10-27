import { ConflictKind, type ExtractionConflict, type ExtractionV13 } from '../../../shared/agentDistillation/v13';

const guardPrefix = '- [A-COVERAGE-01]';

export const coveragePolicy = `# 未配置能力处理策略 v1
平台允许发布部分有依据的能力。pendingTasks 是平台从 skill_id=null 的使命任务中确定的未配置能力，不是已完成技能，也不是新增业务事实。
对这些任务保留任务名称、null 引用和证据，不创建虚构 Skill，不删除岗位目标。仅有未配置能力本身不构成阻止整个分身发布的业务矛盾。
平台会在最终 AGENTS.md 的任务路由写入 coverageGuard：未配置任务只能说明能力范围、询问必要信息并请求已确认规则，不能给出无依据的价格、业务结论、审批承诺或执行动作，不能借用其他技能绕过此限制。
自动处理时，对 deferredConflicts 中的未覆盖项使用 keep；复核时，按“保留任务但未启用能力”检查，不要求补出独立技能。历史 analysis 中仅因这些缺项标为 unresolved，不代表还存在业务矛盾。
该策略只替代“每个使命任务必须有独立 Skill”的要求，不覆盖其他检查。必须逐条检查真实资料矛盾、权限、禁止事项、证据及分类；无法确定安全口径仍不得通过。`;

export function pendingTasks(extraction: ExtractionV13): string[] {
  return [...new Set(extraction.agents.mission.tasks.filter(task => task.skill_id === null).map(task => task.name))];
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
  if (!tasks.length) return '';
  const names = tasks.map(name => JSON.stringify(name).replace(/[<>`*_[\]#|]/g, character => `&#${character.charCodeAt(0)};`)).join('、');
  return `${guardPrefix} 平台能力边界：${names} 尚未配置可执行技能，属于待补充能力，不代表已经掌握。涉及这些任务时，只能说明当前资料未覆盖、询问必要信息并请求已确认的适用规则；在补充规则并完成配置前，不得提供无依据的价格、确定性业务结论、审批承诺或执行操作，也不得借用其他技能绕过此限制。已有禁止、授权和升级规则继续适用。`;
}

export function withCoverageGuard(profile: string, tasks: string[]): string {
  const guard = coverageGuard(tasks);
  if (!guard) return profile;
  const heading = '## 任务路由\n';
  if (!profile.includes(heading)) throw new Error('Coverage guard requires the task routing section');
  const clean = profile.split('\n').filter(line => !line.startsWith(guardPrefix)).join('\n');
  return clean.replace(/^## 任务路由\n\n*/m, `${heading}\n${guard}\n`);
}
