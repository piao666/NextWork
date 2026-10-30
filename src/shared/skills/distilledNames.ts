import { DISTILLED_SKILL_PREFIX } from '../agentDistillation/contracts';

export function semanticSkillName(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && value.length <= 64
    && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value) && !value.startsWith(DISTILLED_SKILL_PREFIX)
    && !/^skill-\d+$/.test(value));
}

export function distilledSkillDisplayName(internalName: string, nameEn: unknown, nameZh: unknown): string {
  if (!internalName.startsWith(DISTILLED_SKILL_PREFIX)) return internalName;
  return semanticSkillName(nameEn) ?? (typeof nameZh === 'string' && nameZh.trim() ? nameZh.trim() : internalName);
}

export function readableDistilledSkillReferences(content: string, skills: Array<{ skillKey: string; nameZh?: string }>): string {
  const names = new Map(skills.filter(skill => skill.nameZh?.trim()).map(skill => [skill.skillKey, skill.nameZh!.trim()]));
  return content.replace(/「(distilled-[a-z0-9-]+)」/g, (original, key: string) => {
    const name = names.get(key);
    return name ? `「${name.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}\[\]<>#]/g, '\\$&')}」` : original;
  });
}
