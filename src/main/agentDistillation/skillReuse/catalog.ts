import crypto from 'node:crypto';

import { DISTILLED_SKILL_PREFIX } from '../../../shared/agentDistillation/contracts';
import { SkillCatalog } from '../../../shared/skills/constants';

export interface ReusableSkill {
  id: string;
  name: string;
  description: string;
  content: string;
  hash: string;
  version?: string;
  aliases?: string[];
}

export const reuseHash = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');
export const validReusableId = (id: string): boolean => Boolean(id.trim()) && id.length <= 160
  && /^[\p{L}\p{N}._:-]+$/u.test(id) && !id.toLowerCase().startsWith(DISTILLED_SKILL_PREFIX) && id !== SkillCatalog.Id;

const aliases = [
  ['word', 'docx', '文档'], ['excel', 'xlsx', '电子表格'], ['powerpoint', 'pptx', '幻灯片'],
  ['dingtalk', '钉钉'], ['meeting', '会议'], ['dashboard', '看板'], ['offline', '离线'],
];

export function searchTokens(text: string): Set<string> {
  const normalized = text.toLowerCase().normalize('NFKC');
  const tokens = new Set(normalized.match(/[a-z0-9]{2,}/g) ?? []);
  for (const segment of normalized.match(/[\u3400-\u9fff]+/g) ?? []) {
    for (let index = 0; index < segment.length - 1; index += 1) tokens.add(segment.slice(index, index + 2));
  }
  for (const group of aliases) if (group.some(term => /^[a-z]+$/.test(term) ? tokens.has(term) : normalized.includes(term))) group.forEach(term => tokens.add(term));
  return tokens;
}

const scoreText = (text: string, query: Set<string>): number => {
  const terms = searchTokens(text);
  return [...query].reduce((score, term) => score + (terms.has(term) ? 1 : 0), 0);
};

export function capabilityExcerpt(content: string, query: string, limit = 1400): string {
  if (content.length <= limit) return content;
  const terms = searchTokens(query);
  const paragraphs = content.split(/\n\s*\n/).flatMap(paragraph => {
    const parts: string[] = [];
    for (let offset = 0; offset < paragraph.length; offset += 600) parts.push(paragraph.slice(offset, offset + 600));
    return parts;
  });
  const ranked = paragraphs.map((text, index) => ({ text, index, score: scoreText(text, terms) }))
    .sort((left, right) => right.score - left.score || left.index - right.index);
  const selected = new Set<number>();
  let used = 0;
  for (const paragraph of ranked) {
    if (used + paragraph.text.length + 2 > limit) continue;
    selected.add(paragraph.index);
    used += paragraph.text.length + 2;
  }
  return paragraphs.filter((_text, index) => selected.has(index)).join('\n\n');
}

export function rankReusableSkills(skills: ReusableSkill[], query: string, manualIds: string[]): ReusableSkill[] {
  const terms = searchTokens(query);
  const unique = new Map<string, ReusableSkill>();
  for (const skill of skills) {
    if (!validReusableId(skill.id)) continue;
    const key = skill.id.toLowerCase();
    if (!unique.has(key)) unique.set(key, skill);
  }
  const indexed = [...unique.values()].map(skill => ({ skill, metadata: searchTokens(`${skill.name}\n${skill.description}`), body: searchTokens(skill.content) }));
  const weights = new Map([...terms].map(term => [term, 1 + Math.log((indexed.length + 1)
    / (1 + indexed.filter(entry => entry.metadata.has(term) || entry.body.has(term)).length))]));
  return indexed
    .map(({ skill, metadata, body }) => ({ skill, score: [...weights].reduce((score, [term, weight]) =>
      score + weight * (Number(metadata.has(term)) * 2 + Number(body.has(term))), 0)
      + (manualIds.some(id => id === skill.id || skill.aliases?.includes(id)) ? 1000 : 0) }))
    .sort((left, right) => right.score - left.score || left.skill.id.localeCompare(right.skill.id))
    .slice(0, 48).map(item => item.skill);
}
