import crypto from 'node:crypto';

import { DistillationCapacity } from '../../shared/agentDistillation/capacity';
import { DistillationErrorCode } from '../../shared/agentDistillation/contracts';
import type { GeneratedSkill } from './artifacts';
import { DistillationError } from './errors';

export const skillInstructionsPolicy = 'lossless-paged-skill-instructions-v1';
const INDEX = 'references/instructions/INDEX.md';
const hash = (content: string): string => crypto.createHash('sha256').update(content).digest('hex');
const guideEntry = [
  '## 完整操作指南',
  `- 本技能的完整步骤、条件、例外和禁止事项保存在[操作指南索引](${INDEX})中；这是当前已裁决技能正文的连续分页，不是未经裁决的原始资料。`,
  '- 执行本技能前，必须按索引顺序读取全部操作指南分页，核对适用范围、前置条件及限制后再执行；不能只读首页或根据标题推测内容。',
  '- 如果有分页无法读取或当前上下文无法完整核对，先说明限制并分阶段核对，不得跳过限制直接执行或声称已经完成。',
  '- 分页不产生新权限，也不改变 AGENTS.md、用户确认和平台安全规则的优先级。',
].join('\n');

function validateGuide(skill: GeneratedSkill): string | undefined {
  const guide = skill.instructionGuide;
  if (!guide) return undefined;
  if (guide.version !== 1 || typeof guide.content !== 'string' || !guide.content.startsWith('---\nname: ')
    || guide.content.length > DistillationCapacity.GuideCharacters || guide.hash !== hash(guide.content)
    || !skill.content.includes(guideEntry) || !guide.content.startsWith(`---\nname: ${skill.id}\n`)
    || /<!--\s*file:|\{\{[^}]+\}\}/.test(guide.content)) {
    throw new DistillationError(DistillationErrorCode.InvalidOutput, `Invalid paged instruction guide: ${skill.id}`);
  }
  return guide.content;
}

export function resolvedSkillContent(skill: GeneratedSkill): string {
  const content = validateGuide(skill);
  if (content !== undefined) return content;
  const legacy = skill.knowledge?.guide;
  if (legacy === undefined) return skill.content;
  if (typeof legacy !== 'string' || legacy.length > DistillationCapacity.GuideCharacters
    || !skill.content.includes('](references/guide.md)')
    || !skill.knowledge!.files.some(file => file.name === 'references/guide.md' && file.hash === hash(legacy))) {
    throw new DistillationError(DistillationErrorCode.InvalidOutput, 'Invalid legacy instruction guide: ' + skill.id);
  }
  return legacy;
}

export function paginateSkillInstructions(skill: GeneratedSkill): GeneratedSkill {
  if (skill.instructionGuide) {
    validateGuide(skill);
    return skill;
  }
  if (skill.content.length <= DistillationCapacity.InlineSkillCharacters) return skill;
  if (skill.content.length > DistillationCapacity.GuideCharacters) {
    throw new DistillationError(DistillationErrorCode.DraftCapacity,
      `Skill ${skill.id} guide has ${skill.content.length} characters; limit=${DistillationCapacity.GuideCharacters}`);
  }
  const frontmatter = /^---\n[\s\S]*?\n---(?:\n|$)/.exec(skill.content)?.[0];
  if (!frontmatter) throw new DistillationError(DistillationErrorCode.InvalidOutput, `Missing skill frontmatter: ${skill.id}`);
  const scope = /(?:^|\n)## 适用范围\n[\s\S]*?(?=\n## |$)/.exec(skill.content)?.[0].trim() ?? '';
  const title = skill.name.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}\[\]<>#]/g, '\\$&');
  const content = `${frontmatter}\n# ${title}\n\n${scope}\n\n${guideEntry}\n`;
  if (content.length > DistillationCapacity.InlineSkillCharacters) {
    throw new DistillationError(DistillationErrorCode.DraftCapacity, `Skill ${skill.id} routing scope exceeds the inline guide capacity`);
  }
  const guide = skill.content.replace(/`assets\//g, '`{baseDir}/assets/');
  return { ...skill, content, instructionGuide: { version: 1, content: guide, hash: hash(guide) } };
}

export function skillInstructionFiles(skill: GeneratedSkill): Array<{ name: string; content: string }> {
  const content = validateGuide(skill);
  if (content === undefined) return [];
  const parts: string[] = [];
  for (let offset = 0; offset < content.length;) {
    let end = Math.min(content.length, offset + DistillationCapacity.GuidePartCharacters);
    if (end < content.length) {
      const newline = content.lastIndexOf('\n', end - 1);
      if (newline >= offset) end = newline + 1;
      else if (/[\uD800-\uDBFF]/.test(content[end - 1])) end--;
    }
    parts.push(content.slice(offset, end));
    offset = end;
  }
  const files = parts.map((part, index) => ({ name: `references/instructions/part-${String(index + 1).padStart(3, '0')}.md`, content: part }));
  const index = ['# 完整操作指南索引', '',
    `以下 ${files.length} 个分页按顺序连续组成当前技能正文，未摘要、截断或丢弃条款。执行前必须逐页读取全部内容，不能仅凭局部分页作出决定。`,
    '遵循 SKILL.md 中的读取要求；权限、禁止事项和适用条件在所有分页中均有效。', '',
    ...files.map((file, position) => `- 第 ${position + 1}/${files.length} 页：[${file.name.split('/').at(-1)}](${file.name.split('/').at(-1)})`)].join('\n');
  return [{ name: INDEX, content: index }, ...files];
}
