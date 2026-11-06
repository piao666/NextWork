import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { DerivationKind } from '../../../shared/agentDistillation/v133';
import { markdownText } from '../artifacts';
import { splitDerivation } from '../v133/derivation';

export const agentsPresentationPolicy = 'task-routing-readable-names-v5';
export const agentsPresentationInstructions = '岗位手册展示约定：主要任务只列任务名称，skill_id 为 null 不追加“尚无可执行 Skill”“待补充能力”等能力状态标签。没有独立 Skill 不等于不能进行岗位范围内的一般知识解答、分析或建议；项目事实、具体业务参数和实际操作权限仍需依据，用户明确限制继续保留。任务路由只呈现切片里实际的分派条件和已确认去向；没有路由或明确兜底时写 - (暂无)，不新增资料覆盖政策、技能缺失警告或通用拒答规则。Skill 的 excludes/不适用范围只限制该 Skill，不代表整个岗位不负责；应先检查其他 Skill 能否承接，不得将单个 Skill 的排除范围合并为岗位禁区、全局禁止规则或强制转人工条件。使命中的负责、主要任务、不负责三行保持 agents.mission 原值，可在这三行之外补充工作方法；mission.excluded 为空则不负责写 (暂无)，不得从 Skill 排除范围推导。岗位通用补全的澄清/信息不足处理属于升级与求助，不因为有这类补全就生成任务路由。用户明确的 fallback 继续保留。其他业务规则、审批、禁止与边界不因本约定删除。';

export const agentsFactRenderingInstructions = '事实保留硬约束：agents 切片内非空的 rules、output、escalate 等原始条款必须在对应章节连续完整保留，一条原文放在一个列表项中，不将其拆成多个列表项，不同义改写，不删条件、数字或否定词；只能调整 Markdown 标记、空格和等价中英文标点。若允许岗位通用补全，应在这些原文条款之外追加与实际岗位和已启用技能相关的工作方法、质量检查、输出组织和必要的澄清求助方式，不得改写原文来补全，也不要因缺少企业事实就将工作方法全部写成 (暂无)。没有依据的工具、权限、记忆机制、具体参数和业务承诺仍保持空缺。';

export interface PublishedSkillMapping { extractionId: string; id: string; displayName?: string; excludes?: string }

function replaceSection(profile: string, heading: string, body: string): string {
  const marker = `${heading}\n`;
  const start = profile.indexOf(marker);
  if (start < 0) throw new Error(`Missing profile section: ${heading}`);
  const next = profile.indexOf('\n## ', start + marker.length);
  return profile.slice(0, start) + `${marker}\n${body}\n` + (next < 0 ? '' : profile.slice(next));
}

export function presentAgentsProfile(profile: string, agents: ExtractionV13['agents'], skills: PublishedSkillMapping[], preserveMission = false): string {
  const identifiers = new Map(skills.map(skill => [skill.extractionId, skill]));
  const fallbackIsMethod = agents.fallback && splitDerivation(agents.fallback.evidence).kind === DerivationKind.Role;
  const routes = agents.routing.flatMap(route => {
    const target = route.skill_id ? identifiers.get(route.skill_id) : undefined;
    if (!target && splitDerivation(route.when.evidence).kind === DerivationKind.Role) return [];
    const name = target?.displayName ?? agents.mission.tasks.find(task => task.skill_id === route.skill_id)?.name;
    return [`- ${markdownText(route.when.value)}${target && name ? ` → 使用「${markdownText(name)}」` : ''}${route.priority ? `；优先级：${markdownText(route.priority.value)}` : ''}${target?.excludes ? `；不适用于：${markdownText(target.excludes)}` : ''}`];
  });
  if (agents.fallback && !fallbackIsMethod) routes.push(`- 请求不属于以上任何一类时：${markdownText(agents.fallback.value)}`);
  const mission = [
    ['负责', markdownText(agents.mission.responsible?.value ?? '(暂无)')],
    ['主要任务', agents.mission.tasks.map(task => markdownText(task.name)).join('、') || '(暂无)'],
    ['不负责', markdownText(agents.mission.excluded?.value ?? '(暂无)')],
  ];
  let result = preserveMission ? profile : replaceSection(profile, '## 使命与职责范围', mission.map(([label, value]) => `- ${label}：${value}`).join('\n'));
  if (preserveMission) result = result.replace(/(## 使命与职责范围\n)([\s\S]*?)(?=\n## |$)/, (_match, heading: string, body: string) =>
    heading + mission.reduce((content, [label, value]) => {
      const matcher = new RegExp(`^[-*] (?:\\*\\*)?${label}(?:\\*\\*)?[：:](?:\\*\\*)?.*$`, 'gm');
      const canonical = `- ${label}：${value}`;
      return matcher.test(content) ? content.replace(matcher, () => canonical) : `${content.trimEnd()}\n${canonical}\n`;
    }, body.replace(/[（(](?:尚无可执行\s*Skill|待补充能力)[）)]/g, '')));
  result = replaceSection(result, '## 任务路由', routes.join('\n') || '- (暂无)');
  if (fallbackIsMethod) {
    const entries = [...new Set([...agents.escalate.map(item => item.value), agents.fallback!.value])];
    const existing = result.split('## 升级与求助\n')[1]?.split('\n## ')[0].replace(/^- \(暂无\)\s*$/gm, '').trim() ?? '';
    const missing = entries.map(markdownText).filter(value => !existing.includes(value));
    result = replaceSection(result, '## 升级与求助', [existing, ...missing.map(value => `- ${value}`)].filter(Boolean).join('\n'));
  }
  return result.trimEnd();
}
