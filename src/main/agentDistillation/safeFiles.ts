import fs from 'node:fs';
import path from 'node:path';

import { DistillationErrorCode } from '../../shared/agentDistillation/contracts';
import { safelyReplaceTextFileSync } from '../libs/safeFileReplace';
import { DistillationError } from './errors';

export function assertSafePath(filePath: string): void {
  let current = path.resolve(filePath);
  for (;;) {
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new DistillationError(DistillationErrorCode.Security);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

export function writeProfileText(filePath: string, content: string): void {
  assertSafePath(filePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  safelyReplaceTextFileSync({ filePath, content, mode: 0o600, tempLabel: 'distillation' });
}
