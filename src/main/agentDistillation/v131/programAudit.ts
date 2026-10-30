import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import type { ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { ChangeOp, type ResolutionChange } from '../../../shared/agentDistillation/v131';
import { applyChanges } from './changes';

export const programAuditPolicy = 'program-generated-audit-v1';
export interface ProgramAudit { policy: string; beforeHash: string; afterHash: string; changes: ResolutionChange[] }
const digest = (value: unknown) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function buildProgramAudit(original: ExtractionV13, resolved: ExtractionV13): ProgramAudit {
  const changes: ResolutionChange[] = [];
  const compare = (before: unknown, after: unknown, location: string): void => {
    if (isDeepStrictEqual(before, after)) return;
    if (before && after && typeof before === 'object' && typeof after === 'object' && !Array.isArray(before) && !Array.isArray(after)) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        compare((before as Record<string, unknown>)[key], (after as Record<string, unknown>)[key], location ? `${location}.${key}` : key);
      }
    } else changes.push({ op: ChangeOp.Set, path: location, value: structuredClone(after) });
  };
  compare(original, resolved, '');
  if (!isDeepStrictEqual(applyChanges(original, changes), resolved)) throw new Error('Program audit could not reconstruct its snapshot');
  return { policy: programAuditPolicy, beforeHash: digest(original), afterHash: digest(resolved), changes };
}
