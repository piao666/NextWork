import { load } from 'js-yaml';

import { DistillationCapacity } from '../../../shared/agentDistillation/capacity';
import { DistillationErrorCode, type DistillationFile, ProfileFile } from '../../../shared/agentDistillation/contracts';
import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import type { GeneratedSkill } from '../artifacts';
import { DistillationError } from '../errors';

const headers = {
  [ProfileFile.Agents]: ['# AGENTS.md - Your Workspace', '## 使命与职责范围', '## 任务路由', '## 规则', '### 必须(MUST)', '### 应该(SHOULD)', '### 禁止(MUST NOT)', '## Tools', '## 记忆使用', '## 输出规范', '## 升级与求助'],
  [ProfileFile.Identity]: ['# IDENTITY.md - Who Am I?'],
  [ProfileFile.Soul]: ['# SOUL.md - Who You Are', '## Core Truths', '## Boundaries', '## Vibe', '## Continuity'],
  [ProfileFile.User]: ['# USER.md - User Model', '## 基本档案', '## 沟通偏好', '## 工作背景', '## 关键关系人', '## 进行中的事项', '## 禁忌与雷区'],
};
const limits = { [ProfileFile.Agents]: 8000, [ProfileFile.Identity]: 600, [ProfileFile.Soul]: 3000, [ProfileFile.User]: 4000 };
export const emptyUser = '# USER.md - User Model\n\n<!-- 暂无已确认的使用者信息；待后续会话补充 -->';
export const userMetadata = /^<!-- observed: (\d{4}-\d{2}-\d{2}) \| status: (active|superseded) \| id: U-(BASIC|COMM|CONTEXT|REL|ACTIVE|AVOID)-(\d{2}) -->$/;

export function validDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function assertNoPlaceholder(content: string): void {
  if (/缺少必填字段|\{\{|\}\}|\[待填\]|\bTODO\b/.test(content)) throw new Error('Unresolved required fields or placeholders');
}

function requireEvidenceText(content: string, values: string[]): void {
  const normalize = (value: string) => value.replace(/[\s\p{P}]/gu, '');
  const normalized = normalize(content);
  for (const value of values) if (!normalized.includes(normalize(value))) throw new Error(`Evidence-backed content was dropped or rewritten; preserve the slice value: ${value.slice(0, 180)}`);
}

export function validateProfile(file: ProfileFile, text: string, extraction: ExtractionV13): string {
  assertNoPlaceholder(text);
  if (text.length > limits[file] || !text.startsWith(`${headers[file][0]}\n\n`)) throw new Error(`Invalid title or length: ${file}`);
  const actual = text.split('\n').filter(line => /^#{1,3} /.test(line));
  const expected = file === ProfileFile.User ? headers[file].filter(heading => actual.includes(heading)) : headers[file];
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Invalid heading order: ${file}`);
  if (file === ProfileFile.Identity) {
    const entries = [['Name', extraction.identity.name], ['Creature', extraction.identity.creature], ['Vibe', extraction.identity.vibe], ['Emoji', extraction.identity.emoji], ['Avatar', extraction.identity.avatar]] as const;
    const lines = text.split('\n').slice(2).filter(Boolean);
    const labels = lines.map(line => entries.findIndex(([label]) => line.startsWith(`- **${label}:** `)));
    if (labels.some((label, index) => index > 0 && label <= labels[index - 1])) throw new Error('Duplicate or reordered identity fields');
    if (!text.includes(`- **Name:** ${extraction.identity.name?.value}`)) throw new Error('Identity name must match extraction');
    for (const line of lines) if (!entries.some(([label, leaf]) => leaf && line === `- **${label}:** ${leaf.value}`)) throw new Error('Unexpected identity field or unsupported value');
  }
  if (file === ProfileFile.Agents) {
    const escalation = text.split('## 升级与求助\n')[1] ?? '';
    requireEvidenceText(escalation, extraction.agents.escalate.map(item => item.value));
    const rules = text.split('## 规则\n')[1]?.split('## Tools')[0] ?? '';
    requireEvidenceText(rules, [...extraction.agents.rules.must, ...extraction.agents.rules.should, ...extraction.agents.rules.must_not].map(item => item.value));
    for (const id of ['A-MISSION-01', 'A-MISSION-02', 'A-MISSION-03', 'A-OUT-01', 'A-OUT-02', 'A-OUT-03']) {
      if (text.split(`[${id}]`).length !== 2) throw new Error(`Required rule missing or duplicated: ${id}`);
    }
    if (!text.includes('- [A-RULE-01] 技能说明与本手册冲突时,以本手册为准。')) throw new Error('Required rule A-RULE-01 changed');
    if (extraction.agents.mission.responsible && /\[A-MISSION-01\][^\n]*[（(]暂无/.test(text)) throw new Error('Mission evidence was dropped');
    for (const task of extraction.agents.mission.tasks) if (!text.includes(task.name)) throw new Error(`Task dropped: ${task.name}`);
    for (const route of extraction.agents.routing) {
      const skill = extraction.skills.find(item => item.id === route.skill_id);
      if (skill?.name && !text.includes(`「${skill.name.value}」`)) throw new Error(`Routing name missing: ${skill.name.value}`);
    }
    if (/\bskill-\d{2}\b/.test(text)) throw new Error('Skill IDs must be rendered as names');
  }
  if (file === ProfileFile.User) {
    const groups = [extraction.user.basic, extraction.user.comm, extraction.user.context, extraction.user.rel, extraction.user.active, extraction.user.avoid];
    if (groups.every(group => !group.length)) {
      if (text !== emptyUser) throw new Error('Invalid empty USER profile');
    } else {
      const expectedHeaders = headers[file].filter((_heading, index) => index === 0 || groups[index - 1].length > 0);
      if (JSON.stringify(actual) !== JSON.stringify(expectedHeaders)) throw new Error('USER sections do not match extraction');
      const comments = text.match(/<!--[\s\S]*?-->/g) ?? [];
      if (comments.length !== groups.reduce((count, group) => count + group.length, 0)) throw new Error('USER entry count mismatch');
      const seen = new Set<string>();
      for (const comment of comments) {
        const match = comment.match(userMetadata);
        if (!match || !validDate(match[1]) || match[1] !== extraction.user.observed?.value || match[2] !== 'active') throw new Error('Invalid USER metadata');
        const id = `${match[3]}-${match[4]}`;
        if (seen.has(id)) throw new Error('Duplicate USER entry ID');
        seen.add(id);
        if (!text.includes(`${comment}\n- `)) throw new Error('USER metadata must precede an entry');
      }
    }
  } else if (text.includes('<!--')) throw new Error(`Unexpected hidden content: ${file}`);
  return text;
}

export function assertRenderable(extraction: ExtractionV13, allowPartialSkills = false): void {
  const missing: string[] = [];
  if (!extraction.identity.name) missing.push('identity.name');
  if (!extraction.agents.mission.responsible) missing.push('agents.mission.responsible');
  if (!extraction.user.observed || !validDate(extraction.user.observed.value)) missing.push('user.observed');
  for (const skill of allowPartialSkills ? [] : extraction.skills) {
    const fields = [!skill.name ? 'name' : '', !(skill.description || skill.scope.applies) ? 'description/scope.applies' : '',
      !skill.steps.length ? 'steps' : '', !skill.outputs.length ? 'outputs' : ''].filter(Boolean);
    if (fields.length) missing.push(`${skill.id}: ${fields.join(', ')}`);
  }
  if (missing.length) throw new DistillationError(DistillationErrorCode.MissingFacts, missing.join('; '));
}

export function renderSkillResult(text: string, skill: ExtractionV13['skills'][number], agentId: string, files: DistillationFile[]): GeneratedSkill {
  assertNoPlaceholder(text);
  if (!/^<!-- file: skills\/[a-z0-9]+(?:-[a-z0-9]+)*\/SKILL\.md -->\n/.test(text)) throw new Error('Invalid skill file marker');
  const content = text.replace(/^<!--[^\n]+-->\n/, '');
  const match = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match || content.length > DistillationCapacity.SkillCharacters || /<!--|^---$/m.test(match?.[2] ?? '')) throw new Error('Invalid SKILL document');
  const metadata = load(match[1]) as Record<string, unknown>;
  if (!metadata || typeof metadata !== 'object' || Object.keys(metadata).sort().join(',') !== 'description,name'
    || metadata.name !== skill.name?.value || typeof metadata.description !== 'string' || !metadata.description.trim()) throw new Error('Invalid SKILL frontmatter');
  const actualHeaders = match[2].split('\n').filter(line => /^#{1,3} /.test(line));
  const expectedHeaders = [`# ${skill.name.value}`, '## 适用范围', '## 输入', '## 执行步骤', '## 完成标准', '## 输出', '## 注意事项', '## 附件说明'];
  if (JSON.stringify(actualHeaders) !== JSON.stringify(expectedHeaders)) throw new Error('Invalid SKILL sections');
  requireEvidenceText(match[2].split('## 执行步骤\n')[1]?.split('\n## ')[0] ?? '', skill.steps.map(step => step.action));
  requireEvidenceText(match[2].split('## 输出\n')[1]?.split('\n## ')[0] ?? '', skill.outputs.map(output => output.value));
  for (const heading of ['## 执行步骤', '## 输出']) {
    const section = match[2].split(`${heading}\n`)[1]?.split('\n## ')[0].trim();
    if (!section || /^[（(]暂无[）)]$/.test(section)) throw new Error(`Required skill content missing: ${heading}`);
  }
  const assets = skill.assets.map(asset => {
    const matches = files.filter(file => file.name === asset.file && !file.excluded && !/仅供参考|不可直接使用/.test(file.note));
    if (matches.length !== 1) throw new Error(`Asset must match one uploaded original: ${asset.file}`);
    if (!content.includes(`assets/${asset.file}`)) throw new Error(`Asset reference missing: ${asset.file}`);
    return{ name: asset.file, fileId: matches[0].id, hash: matches[0].hash };
  });
  if (new Set(assets.map(asset => asset.name.toLowerCase())).size !== assets.length) throw new Error('Duplicate asset names');
  const references = content.match(/assets\/[^\s`"'<>)[\]]+/g) ?? [];
  if (references.some(reference => !assets.some(asset => reference === `assets/${asset.name}`))) throw new Error('Unregistered or unsafe asset reference');
  const id = `distilled-${agentId}-${skill.id}`;
  return { id, name: skill.name.value, assets, content: `---\nname: ${id}\nnameZh: ${JSON.stringify(skill.name.value)}\ndescription: ${JSON.stringify(metadata.description)}\n---\n${match[2]}` };
}
