import { type DistillationFile, ProfileFile } from '../../../shared/agentDistillation/contracts';
import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { type DistillationArtifacts, markdownText, validateArtifacts } from '../artifacts';
import { paginateSkillInstructions, resolvedSkillContent } from '../skillInstructions';
import type { EvidenceInput } from '../v13/evidence';
import { renderDecisionArtifacts } from '../v131/deterministicRendering';
import { isExecutableSkill } from '../v131/partialSkills';
import { presentAgentsProfile } from './agentsPresentation';
import { guardMissingSkillResources } from './skillResources';

export const continuity = [
  '- 使用会话上下文：先使用已提供的 `IDENTITY.md`、`USER.md`、`AGENTS.md` 内容，缺少必要上下文时再读取相应文件。',
  '- 何时更新本文件：学到稳定的做事方式，或立场需要调整时。',
  '- 改动要告知用户：说明改了什么、为什么改。',
].join('\n');

export function plainRuleLists(text: string): string {
  return text.replace(/^- \[A-[A-Z-]+-\d+\] /gm, '- ');
}

export function renderV132Fallback(extraction: ExtractionV13, agentId: string, sources: EvidenceInput[], files: DistillationFile[]): DistillationArtifacts {
  const artifacts = renderDecisionArtifacts(extraction, agentId, sources, files, { includeCoverageGuard: false });
  artifacts.files[ProfileFile.Identity] = artifacts.files[ProfileFile.Identity].replace(/\*\*(Name|Creature|Vibe|Emoji|Avatar):\*\*/g, '$1:');
  artifacts.files[ProfileFile.User] = artifacts.files[ProfileFile.User].replace(/ \| id: U-[A-Z]+-\d+/g, '');
  const skillIds = extraction.skills.filter(isExecutableSkill).map((skill, index) => ({ extractionId: skill.id, id: artifacts.skills[index].id,
    displayName: artifacts.skills[index].name, excludes: skill.scope.excludes?.value }));
  artifacts.files[ProfileFile.Agents] = presentAgentsProfile(plainRuleLists(artifacts.files[ProfileFile.Agents]), extraction.agents, skillIds);
  const soul = extraction.soul;
  const list = (values: string[]): string => values.map(value => `- ${markdownText(value)}`).join('\n');
  artifacts.files[ProfileFile.Soul] = ['# SOUL.md - Who You Are', '', '## Core Truths', '',
    list(soul.core_truths.length ? soul.core_truths.map(leaf => leaf.value) : ['准确优先于速度，没核对过的不当作结论。']), '', '## Boundaries', '',
    list(soul.boundaries.length ? soul.boundaries.map(leaf => leaf.value) : ['坦诚表达判断与不确定性，尊重用户的决定。']), '', '## Vibe', '',
    markdownText(soul.vibe.tone?.value ?? '克制、直接、不客套'),
    ...soul.vibe.good_examples.map(leaf => `- 应该说：${markdownText(leaf.value)}`),
    ...soul.vibe.bad_examples.map(leaf => `- 不应该说：${markdownText(leaf.value)}`), '', '## Continuity', '', continuity].join('\n');
  for (const skill of artifacts.skills) {
    skill.content = resolvedSkillContent(skill);
    delete skill.instructionGuide;
    const description = /^description: (.+)$/m.exec(skill.content)![1];
    const fullDescription = JSON.parse(description) as string;
    const descriptionBody = markdownText(fullDescription);
    const body = skill.content.replace(/^---\n[\s\S]*?\n---\n/, '');
    if (!body.includes(descriptionBody)) {
      skill.content = skill.content.replace(/^(# [^\n]+\n)/m, heading => `${heading}\n## 技能说明\n\n${descriptionBody}\n`);
    }
    skill.content = skill.content.replace(/^description: .+$/m, () => `description: ${JSON.stringify(fullDescription.replace(/\s+/g, ' ').slice(0, 160))}`);
    skill.content = skill.content.split(/(?=^## )/m).filter(section => !/^## [^\n]+\n- \(暂无\)\s*$/.test(section)).join('');
    for (const asset of skill.assets ?? []) skill.content = skill.content.replaceAll(`\`assets/${asset.name}\``, `\`{baseDir}/assets/${asset.name}\``);
    skill.content = skill.content.trim();
    Object.assign(skill, paginateSkillInstructions(guardMissingSkillResources(skill)));
  }
  validateArtifacts(artifacts);
  return artifacts;
}
