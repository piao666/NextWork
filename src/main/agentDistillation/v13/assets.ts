import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { DistillationErrorCode, type DistillationFile } from '../../../shared/agentDistillation/contracts';
import type { GeneratedSkill } from '../artifacts';
import { DistillationError } from '../errors';
import { assertSafePath } from '../safeFiles';

export function copySkillAssets(skill: GeneratedSkill, files: DistillationFile[], sourceRoot: string, targetRoot: string): void {
  for (const asset of skill.assets ?? []) {
    const file = files.find(item => item.id === asset.fileId && item.hash === asset.hash && item.name === (asset.sourceName ?? asset.name));
    if (!file || /[\\/:\x00-\x1f]/.test(asset.name) || /[. ]$/.test(asset.name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(asset.name)
      || !/^file-\d+\.[a-z0-9]+$/.test(file.id)) throw new DistillationError(DistillationErrorCode.Security);
    const source = path.join(sourceRoot, file.id);
    const target = path.join(targetRoot, 'assets', asset.name);
    assertSafePath(source);
    assertSafePath(target);
    const content = fs.readFileSync(source);
    if (crypto.createHash('sha256').update(content).digest('hex') !== asset.hash) throw new DistillationError(DistillationErrorCode.SourceMismatch);
    if (fs.existsSync(target)) {
      if (!fs.readFileSync(target).equals(content)) throw new DistillationError(DistillationErrorCode.Conflict);
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, { flag: 'wx', mode: 0o600 });
    }
  }
}
