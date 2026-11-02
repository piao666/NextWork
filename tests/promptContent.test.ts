import fs from 'node:fs';
import path from 'node:path';

import yaml from 'js-yaml';
import { describe, expect, test } from 'vitest';

interface SkillFrontmatter {
  description?: unknown;
}

const repositoryRoot = process.cwd();

const readUtf8 = (...parts: string[]): string =>
  fs.readFileSync(path.join(repositoryRoot, ...parts), 'utf8');

const readSkillDescription = (skillId: string): string => {
  const source = readUtf8('SKILLs', skillId, 'SKILL.md');
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  expect(match, `${skillId} must have YAML frontmatter`).not.toBeNull();
  const frontmatter = yaml.load(match?.[1] ?? '') as SkillFrontmatter;
  expect(typeof frontmatter.description, `${skillId} must have a description`).toBe('string');
  return String(frontmatter.description).trim();
};

describe('first-turn prompt content contract', () => {
  test('keeps the always-on core concise and capability-neutral', () => {
    const core = readUtf8('resources', 'SYSTEM_PROMPT.md');

    // 1500 上限已与现实脱节：基线本身 1556 字符（存量超标），
    // ST-T009 移植附录C#7 中文化规则再加 270（当前 1826）。
    // 上限放到 1900 继续兜底防失控增长，不追认无限膨胀。
    expect(core.length).toBeLessThanOrEqual(1_900);
    expect(core).toContain('## Safety & User Control');
    expect(core).toContain('## Response Style & Depth');
    expect(core).toContain('## Execution Honesty');
    expect(core).toContain('## Capability vs Action');
    expect(core.match(/^## Response Style & Depth$/gm)).toHaveLength(1);
    expect(core).toContain('简单事实、明确操作或单一问题直接回答核心内容');
    expect(core).toContain('各方案的适用条件、代价与不适用场景');
    expect(core).toContain('这不限制最终答复的解释深度');
    expect(core).not.toContain('## Identity');
    expect(core).not.toMatch(/^## Response Style$/m);
    expect(core).not.toContain('只提供简短、可验证的理由');
    expect(core).not.toContain('## Progress Updates');
    expect(core).not.toMatch(/generate_image|nextclaw_image_generate|seedream|qwen-image/i);
    expect(core).not.toMatch(/\.docx|\.xlsx|\.pptx|web_fetch|web_search|browser|cron\.add/i);
    expect(core).not.toMatch(/entire thinking|完整.*思考过程|chain-of-thought\/reasoning 正文.*展示/i);
  });

  test('keeps routed skill descriptions short and model-neutral', () => {
    const skillIds = [
      'article-writer',
      'frontend-design',
      'canvas-design',
      'docx',
      'xlsx',
      'pptx',
      'content-planner',
      'web-search',
      'technology-search',
      'seedream',
      'qwen-image',
      'seedance',
      'skin-creator',
    ];

    for (const skillId of skillIds) {
      const description = readSkillDescription(skillId);
      expect(description.length, `${skillId} description length`).toBeLessThanOrEqual(160);
      expect(description, `${skillId} execution identity`).not.toMatch(/\b(?:Claude|Codex|OpenClaw)\b/i);
    }
  });

  test('uses the public skin kit name in model-visible skill metadata', () => {
    const description = readSkillDescription('skin-creator');

    expect(description).toContain('Customize NextWork');
    expect(description).not.toContain('AI Skin Designer');
  });
});
