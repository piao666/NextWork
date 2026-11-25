import type { GeneratedSkill } from '../artifacts';
import { skillInstructionFiles } from '../skillInstructions';

export const skillResourcePolicy = 'explicit-missing-resource-guard-v1';

const normalize = (value: string): string => value.replace(/^\{baseDir\}\//, '').replace(/^\.\//, '');
const resourceStart = /^(?:\{baseDir\}\/|\.\/)?(?:assets|scripts|references)\//;

export function missingSkillResources(content: string, target: GeneratedSkill): string[] {
  const allowed = new Set([
    ...(target.assets ?? []).map(asset => `assets/${asset.name}`),
    ...skillInstructionFiles(target).map(file => file.name),
    ...(target.knowledge?.files ?? []).map(file => file.name),
  ]);
  const resources = new Set<string>();
  const text = content.replace(/\\([\\`*_{}\[\]<>#])/g, '$1');
  const remaining = text.replace(/`([^`\n]+)`|\]\(([^\n)]+)\)/g, (match, code: string | undefined, link: string | undefined) => {
    const path = (code ?? link ?? '').trim();
    if (!resourceStart.test(path)) return match;
    resources.add(normalize(path));
    return ' ';
  });
  for (const match of remaining.matchAll(/(?:^|[\s`("'<\[>])((?:\{baseDir\}\/|\.\/)?(?:assets|scripts|references)\/[^\s`"'<>\[\]()，。；：！？]+)/gm)) {
    resources.add(normalize(match[1].replace(/[.,;:!?]+$/, '')));
  }
  return [...resources].filter(path => !allowed.has(path));
}

export function missingResourceGuard(path: string): string {
  return `- 未提供资源：\`${path}\`。该路径仅保留为原文说明，不代表文件已存在或能力已安装。依赖该资源的步骤必须暂停，先请用户提供并核实文件；不得直接读取、执行、虚构结果或声称已完成。本限制优先于正文中涉及该资源的操作指令。`;
}

export function guardMissingSkillResources(target: GeneratedSkill): GeneratedSkill {
  const guards = missingSkillResources(target.content, target).map(missingResourceGuard)
    .filter(guard => !target.content.includes(guard));
  if (!guards.length) return target;
  return { ...target, content: `${target.content}\n\n## 未提供资源与执行前置条件\n\n${guards.join('\n')}\n` };
}
