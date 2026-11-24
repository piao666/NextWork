import fs from 'node:fs/promises';
import path from 'node:path';

import type { SkillCatalogEntry } from '../../skills/skillCatalog';
import { checkCancelled } from '../errors';
import { type ReusableSkill, reuseHash, validReusableId } from './catalog';

interface InstalledSkill {
  id: string; skillKey: string; enabled: boolean; lockedReason?: string; version?: string;
}

export async function readReusableLibrary(options: {
  definitions: readonly SkillCatalogEntry[];
  installed: readonly InstalledSkill[];
  read: (directory: string) => string | null;
  signal: AbortSignal;
}): Promise<{ skills: ReusableSkill[]; incomplete: boolean }> {
  const skills: ReusableSkill[] = [];
  let incomplete = false;
  let bytes = 0;
  for (const entry of options.definitions) {
    checkCancelled(options.signal);
    if (!entry.modelVisible || !validReusableId(entry.skillKey)) continue;
    const installed = options.installed.find(skill => skill.skillKey === entry.skillKey || skill.id === entry.skillKey);
    if (installed && (!installed.enabled || installed.lockedReason)) continue;
    try {
      const info = await fs.stat(entry.filePath);
      if (!info.isFile() || info.size > 1024 * 1024) { incomplete = true; continue; }
      bytes += info.size;
      if (bytes > 32 * 1024 * 1024) { incomplete = true; break; }
      const content = options.read(path.dirname(entry.filePath));
      if (!content?.trim() || content.length > 1024 * 1024) { incomplete = true; continue; }
      skills.push({ id: entry.skillKey, name: entry.name, description: entry.description, content,
        hash: reuseHash(content), version: installed?.version, aliases: installed ? [installed.id, installed.skillKey] : [] });
    } catch { incomplete = true; }
  }
  checkCancelled(options.signal);
  return { skills, incomplete };
}
