import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { SkillCatalog } from '../../shared/skills/constants';
import { buildSkillCatalogIndex, getSkillCatalogRedactionLines, writeSkillCatalog } from './skillCatalog';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('skill catalog', () => {
  test('indexes only model-visible skills and keeps OpenClaw skill keys', () => {
    const content = buildSkillCatalogIndex([
      {
        skillKey: 'remotion-best-practices',
        name: 'Remotion',
        description: 'Create videos | with React',
        filePath: 'C:\\skills\\remotion\\SKILL.md',
        modelVisible: true,
        source: 'local',
      },
      {
        skillKey: 'missing-bin',
        name: 'Missing bin',
        description: 'Unavailable',
        filePath: 'C:\\skills\\missing\\SKILL.md',
        modelVisible: false,
      },
      {
        skillKey: SkillCatalog.Id,
        name: 'Catalog',
        description: 'Generated',
        filePath: 'C:\\skills\\skill-catalog\\SKILL.md',
        modelVisible: true,
        source: 'openclaw-extra',
      },
      {
        skillKey: 'missing-path',
        name: 'Missing path',
        description: 'Must not be indexed',
        filePath: '',
        modelVisible: true,
      },
    ]);

    expect(content).toContain('当前共有 1 个可用技能');
    expect(content).toContain('| `remotion-best-practices` | Remotion |');
    expect(content).toContain('Remotion');
    expect(content).toContain('Create videos \\| with React');
    expect(content).toContain('C:/skills/remotion/SKILL.md');
    expect(content).not.toContain('Missing bin');
    expect(content).not.toContain('Missing path');
    expect(content).not.toContain('| Catalog |');
  });

  test('writes a stable generated skill and index', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-catalog-'));
    tempDirs.push(root);
    const entries = [{
      skillKey: 'docx',
      name: 'Word documents',
      description: 'Create and edit docx files',
      filePath: path.join(root, 'docx', 'SKILL.md'),
      modelVisible: true,
    }, {
      skillKey: 'docx',
      name: 'Duplicate Word documents',
      description: 'Duplicate key',
      filePath: path.join(root, 'duplicate-docx', 'SKILL.md'),
      modelVisible: true,
    }];

    const first = writeSkillCatalog(root, entries);
    const second = writeSkillCatalog(root, entries);

    expect(first.changed).toBe(true);
    expect(second.changed).toBe(false);
    expect(first.count).toBe(1);
    expect(first.skillKeys).toEqual(['docx']);
    expect(first.indexEntries).toEqual([{
      id: 'docx',
      name: 'Word documents',
      description: 'Create and edit docx files',
    }]);
    expect(fs.readFileSync(path.join(first.catalogDir, 'SKILL.md'), 'utf8'))
      .toContain(`name: ${SkillCatalog.Id}`);
    expect(fs.readFileSync(path.join(first.catalogDir, 'INDEX.md'), 'utf8'))
      .toContain('Word documents');
  });

  test('exposes written index rows for thinking redaction', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-catalog-redaction-'));
    tempDirs.push(root);

    writeSkillCatalog(root, [{
      skillKey: 'weather',
      name: 'Weather',
      description: '查询天气',
      filePath: path.join(root, 'weather', 'SKILL.md'),
      modelVisible: true,
    }]);

    const lines = getSkillCatalogRedactionLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('| `weather` |');
    expect(lines[0]).toContain('SKILL.md');

    writeSkillCatalog(root, []);
    expect(getSkillCatalogRedactionLines()).toEqual([]);
  });

  test('keeps the local source when duplicate skill keys differ only by case', () => {
    const content = buildSkillCatalogIndex([
      {
        skillKey: 'weather',
        name: 'NextWork weather',
        description: 'Product weather skill',
        filePath: 'C:\\NextWork\\SKILLs\\weather\\SKILL.md',
        modelVisible: true,
        source: 'local',
      },
      {
        skillKey: 'Weather',
        name: 'OpenClaw weather',
        description: 'Bundled runtime weather skill',
        filePath: 'C:\\OpenClaw\\skills\\weather\\SKILL.md',
        modelVisible: true,
        source: 'openclaw-bundled',
      },
      {
        skillKey: 'openclaw-only',
        name: 'OpenClaw-only skill',
        description: 'A runtime skill with no NextWork duplicate',
        filePath: 'C:\\OpenClaw\\skills\\openclaw-only\\SKILL.md',
        modelVisible: true,
        source: 'openclaw-bundled',
      },
    ]);

    expect(content).toContain('NextWork weather');
    expect(content).not.toContain('OpenClaw weather');
    expect(content).toContain('OpenClaw-only skill');
  });
});
