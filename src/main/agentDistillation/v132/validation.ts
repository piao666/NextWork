import { FAILSAFE_SCHEMA, load } from 'js-yaml';

import { containsAgentsManagedMarker } from '../../../shared/agent/agentsMd';
import { DistillationCapacity } from '../../../shared/agentDistillation/capacity';
import { ProfileFile } from '../../../shared/agentDistillation/contracts';
import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { semanticSkillName } from '../../../shared/skills/distilledNames';
import { type GeneratedSkill, markdownText } from '../artifacts';
import { resolvedSkillContent, skillInstructionFiles } from '../skillInstructions';
import { validDate } from '../v13/rendering';
import { validateV140User } from '../v140/userProfile';
import { plainRuleLists } from './fallback';

const headers = {
  [ProfileFile.Identity]: ['# IDENTITY.md - Who Am I?'],
  [ProfileFile.Soul]: ['# SOUL.md - Who You Are', '## Core Truths', '## Boundaries', '## Vibe', '## Continuity'],
  [ProfileFile.User]: ['# USER.md - User Model'],
  [ProfileFile.Agents]: ['# AGENTS.md - Your Workspace', '## 使命与职责范围', '## 任务路由', '## 规则', '## Tools', '## 记忆使用', '## 输出规范', '## 升级与求助'],
};
const limits = { [ProfileFile.Identity]: 600, [ProfileFile.Soul]: 3000, [ProfileFile.User]: 4000, [ProfileFile.Agents]: 8000 };
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function normalizeV132Routing(text: string, skills: Array<{ id: string; extractionId: string; displayName: string }>): string {
  return text.replace(/(## 任务路由\n)([\s\S]*?)(?=\n## |$)/, (_match, heading: string, body: string) => heading
    + body.replace(/(使用|先走|再进|调用)「([^」]+)」/g, (_reference, verb: string, name: string) => {
      const matches = skills.filter(skill => skill.id === name || skill.extractionId === name || skill.displayName === name || markdownText(skill.displayName) === name);
      if (matches.length !== 1) throw new Error('Routing references an unknown or ambiguous skill');
      return `${verb}「${matches[0].id}」`;
    }));
}

function validMarkdown(text: string, limit: number): void {
  if (!text.trim() || text.length > limit || containsAgentsManagedMarker(text)
    || /\{\{[^}]+\}\}|\bTODO\b|\0|<!--\s*(?:缺少|字段格式无效|输入结构无效|输入条目无效|预算|超出|冲突|无法|错误)/.test(text)) {
    throw new Error('Renderer returned an error marker, placeholder, or oversized document');
  }
}

export function validateV132Profile(file: ProfileFile, input: string, extraction: ExtractionV13, allowCompletion = false): string {
  const text = plainRuleLists(input).replace(/ \| id: U-[A-Z]+-\d+/g, '').trim();
  validMarkdown(text, limits[file]);
  const lines = text.split('\n');
  if (lines[0] !== headers[file][0]) throw new Error(`Missing ${file} title`);
  let previous = -1;
  for (const heading of headers[file]) {
    const position = lines.indexOf(heading);
    if (position <= previous) throw new Error(`Missing or reordered ${file} section: ${heading}`);
    previous = position;
  }
  if (file === ProfileFile.Identity) {
    const name = /^- (?:\*\*)?Name:(?:\*\*)?\s*(.+)$/m.exec(text)?.[1];
    if (name !== extraction.identity.name?.value && name !== markdownText(extraction.identity.name?.value ?? '')) throw new Error('Rendered identity name differs from submitted name');
  }
  if (file === ProfileFile.User) {
    if (allowCompletion) {
      validateV140User(text, extraction.user);
      return text;
    }
    const observed = extraction.user.observed?.value;
    if (!observed || !validDate(observed)) throw new Error('Missing valid observation date');
    const metadata = [...text.matchAll(/<!--\s*observed:\s*(.*?)\s*\|\s*status:\s*(.*?)\s*-->/g)];
    if (metadata.some(match => match[1] !== observed || match[2] !== 'active')) throw new Error('Invalid user observation metadata');
    if (/^- /m.test(text) && !metadata.length) throw new Error('Missing user observation metadata');
  }
  return text;
}

export function validateV132Skill(input: string, target: GeneratedSkill): GeneratedSkill {
  validMarkdown(input, DistillationCapacity.SkillCharacters);
  const marker = /^<!--\s*file:\s*skills\/([a-z0-9-]+)\/SKILL\.md\s*-->\s*\n/.exec(input);
  const text = (marker ? input.slice(marker[0].length) : input).trim();
  const frontmatter = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(text);
  if (!frontmatter) throw new Error('Missing skill YAML frontmatter');
  const metadata = load(frontmatter[1], { schema: FAILSAFE_SCHEMA }) as Record<string, unknown>;
  if (!metadata || typeof metadata.name !== 'string' || metadata.name.length > 64 || !slugPattern.test(metadata.name)
    || (marker && marker[1] !== metadata.name) || !slugPattern.test(target.id) || target.id.length > 64) throw new Error('Invalid skill slug or file marker');
  if (typeof metadata.description !== 'string' || !metadata.description.trim() || metadata.description.length > 160 || /[\r\n]/.test(metadata.description)) throw new Error('Invalid skill description');
  const body = frontmatter[2].trim();
  const heading = body.split('\n')[0];
  if (heading !== `# ${target.name}` && heading !== `# ${markdownText(target.name)}`) throw new Error('Skill display name differs from resolved name');
  if (!body.slice(heading.length).trim() || /<!--\s*file:/.test(body)) throw new Error('Empty or multiple skill documents');
  const allowed = new Set([...(target.assets ?? []).map(asset => `{baseDir}/assets/${asset.name}`),
    ...skillInstructionFiles(target).map(file => file.name)]);
  for (const match of body.matchAll(/(?:\{baseDir\}\/)?(?:assets|scripts|references)\/[^`\n)<>]+/g)) {
    if (!allowed.has(match[0])) throw new Error('Skill references an undeclared runtime resource');
  }
  const nameEn = semanticSkillName(metadata.nameEn, metadata.name, target.nameEn);
  const content = ['---', `name: ${target.id}`, `nameZh: ${JSON.stringify(target.name)}`,
    ...(nameEn ? [`nameEn: ${JSON.stringify(nameEn)}`] : []), `description: ${JSON.stringify(metadata.description)}`, '---', '', body].join('\n');
  validMarkdown(content, DistillationCapacity.SkillCharacters);
  const result = { ...target, ...(nameEn ? { nameEn } : {}), content };
  resolvedSkillContent(result);
  return result;
}
