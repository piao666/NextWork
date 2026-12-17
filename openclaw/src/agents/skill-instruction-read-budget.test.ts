import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { wrapReadToolWithSkillContent } from './agent-tools.read';

// The runtime read cap rises with context and saturates at 200k. Cover the
// smallest supported budget tested (100k), common 128k/200k models and the 1M
// model used in acceptance. Smaller local-model contexts are outside this gate.
const MODEL_CONTEXTS = [100_000, 128_000, 200_000, 1_000_000] as const;
const SKILLS_ROOT = path.resolve(__dirname, '../../../SKILLs');

type SkillDocument = { locator: string; relativePath: string; content: string };

function markdownFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) return [];
    const candidate = path.join(directory, entry.name);
    if (entry.isDirectory()) return markdownFiles(candidate);
    return entry.name.toLowerCase().endsWith('.md') ? [candidate] : [];
  });
}

function bundledDocuments(): SkillDocument[] {
  return fs.readdirSync(SKILLS_ROOT, { withFileTypes: true }).flatMap((entry) => {
    const skillDirectory = path.join(SKILLS_ROOT, entry.name);
    if (!entry.isDirectory() || !fs.existsSync(path.join(skillDirectory, 'SKILL.md'))) return [];
    return markdownFiles(skillDirectory).map((file) => ({
      locator: `/skills/${entry.name}/${path.relative(skillDirectory, file).split(path.sep).join('/')}`,
      relativePath: path.relative(SKILLS_ROOT, file),
      content: fs.readFileSync(file, 'utf8'),
    }));
  });
}

type ReadTool = ReturnType<typeof wrapReadToolWithSkillContent>;
type ReadResult = Awaited<ReturnType<ReadTool['execute']>>;

function completeText(result: ReadResult): string {
  return result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
}

function expectedReadText(content: string): string {
  // The read tool decodes text with any leading byte-order mark removed.
  return content.replace(/^\uFEFF/, '');
}

describe('bundled skill whole-document delivery', () => {
  const documents = bundledDocuments();
  const skills = fs.readdirSync(SKILLS_ROOT, { withFileTypes: true }).filter((entry) =>
    fs.existsSync(path.join(SKILLS_ROOT, entry.name, 'SKILL.md')));
  const officeSkills = ['office-base', 'office-routing', 'docx', 'xlsx', 'pptx', 'pdf'];
  const skillsWithReferences = skills.filter((entry) => officeSkills.includes(entry.name));

  test('contains every bundled entry plus Office references, rules and subdirectory guides', () => {
    const paths = documents.map((document) => document.relativePath);
    for (const skill of skills) expect(paths).toContain(path.join(skill.name, 'SKILL.md'));
    for (const skill of skillsWithReferences) {
      for (const file of markdownFiles(path.join(SKILLS_ROOT, skill.name))) {
        expect(paths).toContain(path.relative(SKILLS_ROOT, file));
      }
    }
    expect(skills.length).toBeGreaterThan(20);
    expect(documents.length).toBeGreaterThan(skills.length);
  });
  for (const contextWindowTokens of MODEL_CONTEXTS) {
    test(`serves every bundled instruction document whole at ${contextWindowTokens} context tokens`, async () => {
      const tool = wrapReadToolWithSkillContent(
        {
          name: 'read',
          label: 'read',
          description: 'read a file',
          parameters: {},
          execute: async () => {
            throw new Error('Whole skill delivery must not fall back to filesystem paging');
          },
        } as never,
        documents.map((document) => ({ filePath: document.locator, readContent: document.content })),
        { modelContextWindowTokens: contextWindowTokens },
      );

      for (const document of documents) {
        const result = await tool.execute('office-skill-budget', { path: document.locator });
        const text = completeText(result);
        expect(text, `${document.relativePath} at ${contextWindowTokens} tokens`).toBe(expectedReadText(document.content));
        expect(text).not.toContain('cannot be partially served');
      }
    });
  }
});
