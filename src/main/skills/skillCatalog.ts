import fs from 'node:fs';
import path from 'node:path';

import type { TurnSkillIndexEntry } from '../../shared/skillRouting';
import { SkillCatalog } from '../../shared/skills/constants';

export type SkillCatalogEntry = {
  skillKey: string;
  name: string;
  description: string;
  filePath: string;
  modelVisible: boolean;
  source?: 'local' | 'openclaw-extra' | 'openclaw-bundled';
};

const SOURCE_PRIORITY: Record<NonNullable<SkillCatalogEntry['source']>, number> = {
  local: 0,
  'openclaw-extra': 1,
  'openclaw-bundled': 2,
};

const SKILL_CATALOG_CONTENT = `---
name: ${SkillCatalog.Id}
description: 本机可用技能的轻量目录。执行可能存在专用技能的任务前，必须先读取 INDEX.md 发现最匹配的技能，再决定如何执行。
metadata:
  generated: true
---

# 技能发现目录

本技能只负责发现，不替用户执行具体任务。

1. 用户点名某个技能、询问有哪些技能，或任务涉及文件、Office、数据分析、网页、外部服务等专门流程时，先读取本目录的 \`${SkillCatalog.IndexFileName}\`。
2. 在使用 Python、Shell 或其他通用工具自行实现前，根据名称和说明选择最匹配的一项，再读取该项列出的 \`SKILL.md\`。
3. 找到匹配技能后遵循其流程；不要绕过已有技能另写一套实现，除非该技能明确要求这样做或确认没有匹配项。
4. 一次优先读取一个技能；只有任务确实需要多个技能时才继续选择。
5. 未读取 \`${SkillCatalog.IndexFileName}\` 前，不得声称用户点名的技能不存在。
6. \`${SkillCatalog.IndexFileName}\` 由应用生成，不要编辑。
`;

function normalizeInlineText(value: string, maxChars: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, maxChars).replaceAll('|', '\\|');
}

function normalizeSkillPath(filePath: string): string {
  return path.resolve(filePath).replace(/\\/g, '/').replaceAll('`', '\\`');
}

function collectVisibleEntries(entries: readonly SkillCatalogEntry[]) {
  const visible = entries
    .filter(entry => (
      entry.modelVisible
      && entry.skillKey.trim() !== SkillCatalog.Id
      && entry.filePath.trim().length > 0
    ))
    .map(entry => ({
      skillKey: entry.skillKey.trim(),
      name: normalizeInlineText(entry.name || entry.skillKey, 120),
      description: normalizeInlineText(entry.description, 240),
      filePath: normalizeSkillPath(entry.filePath),
      source: entry.source,
    }))
    .filter(entry => entry.skillKey && entry.filePath)
    .sort((left, right) => left.skillKey.localeCompare(right.skillKey, 'en'));

  const unique = new Map<string, typeof visible[number]>();
  for (const entry of visible) {
    const key = entry.skillKey.toLowerCase();
    const current = unique.get(key);
    if (!current) {
      unique.set(key, entry);
      continue;
    }
    const currentSource = SOURCE_PRIORITY[current.source ?? 'local'];
    const candidateSource = SOURCE_PRIORITY[entry.source ?? 'local'];
    if (candidateSource < currentSource) {
      unique.set(key, entry);
    }
  }
  return [...unique.values()];
}

/**
 * Index rows of the last written catalog. Rows embed absolute local skill
 * paths, so reasoning that echoes the generated index must not surface them
 * (see the generated-catalog sanitizer in openclawRuntimeAdapter).
 */
let skillCatalogRedactionLines: readonly string[] = [];

export const getSkillCatalogRedactionLines = (): readonly string[] => skillCatalogRedactionLines;

const collectSkillCatalogRedactionLines = (indexContent: string): string[] => indexContent
  .split('\n')
  .map(line => line.trim())
  .filter(line => line.startsWith('| `'));

export function buildSkillCatalogIndex(entries: readonly SkillCatalogEntry[]): string {
  const unique = collectVisibleEntries(entries);
  const rows = unique.map(entry => (
    `| \`${entry.skillKey.replaceAll('`', '')}\` | ${entry.name || entry.skillKey} | ${entry.description || '-'} | \`${entry.filePath}\` |`
  ));

  return [
    '# 可用技能索引',
    '',
    `当前共有 ${unique.length} 个可用技能。`,
    '',
    '| 技能键名 | 技能 | 用途 | SKILL.md |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}

function writeFileIfChanged(filePath: string, content: string): boolean {
  try {
    if (fs.readFileSync(filePath, 'utf8') === content) {
      return false;
    }
  } catch {
    // Missing or unreadable generated files are replaced below.
  }

  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, content, 'utf8');
  fs.renameSync(tempPath, filePath);
  return true;
}

export function writeSkillCatalog(
  generatedRoot: string,
  entries: readonly SkillCatalogEntry[],
): {
  changed: boolean;
  count: number;
  skillKeys: string[];
  indexEntries: TurnSkillIndexEntry[];
  entries: SkillCatalogEntry[];
  catalogDir: string;
} {
  const catalogDir = path.join(generatedRoot, SkillCatalog.Id);
  fs.mkdirSync(catalogDir, { recursive: true });
  const visibleEntries = collectVisibleEntries(entries);
  const indexContent = buildSkillCatalogIndex(entries);
  const skillChanged = writeFileIfChanged(
    path.join(catalogDir, SkillCatalog.SkillFileName),
    SKILL_CATALOG_CONTENT,
  );
  const indexChanged = writeFileIfChanged(
    path.join(catalogDir, SkillCatalog.IndexFileName),
    indexContent,
  );
  skillCatalogRedactionLines = collectSkillCatalogRedactionLines(indexContent);
  const count = visibleEntries.length;
  const skillKeys = visibleEntries.map(entry => entry.skillKey);
  const indexEntries = visibleEntries.map(entry => ({
    id: entry.skillKey,
    name: entry.name,
    description: entry.description,
  }));
  return {
    changed: skillChanged || indexChanged,
    count,
    skillKeys,
    indexEntries,
    entries: visibleEntries.map(entry => ({ ...entry, modelVisible: true })),
    catalogDir,
  };
}
