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

    expect(core.length).toBeLessThanOrEqual(1_500);
    expect(core).toContain('## Safety & User Control');
    expect(core).toContain('## Execution Honesty');
    expect(core).toContain('## Capability vs Action');
    expect(core).not.toContain('## Identity');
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
    ];

    for (const skillId of skillIds) {
      const description = readSkillDescription(skillId);
      expect(description.length, `${skillId} description length`).toBeLessThanOrEqual(160);
      expect(description, `${skillId} execution identity`).not.toMatch(/\b(?:Claude|Codex|OpenClaw)\b/i);
    }
  });
});
