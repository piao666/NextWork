import type { SourceBlock } from '../../../shared/office/requirements/types';

/** Hard per-document budgets for evidence extraction (Mike's parse limits). */
export const PARSE_LIMITS = {
  maxInputBytes: 150 * 1024 * 1024,
  maxTextBytes: 16 * 1024 * 1024,
  timeoutMs: 180_000,
} as const;

export interface TextBudgetResult {
  blocks: SourceBlock[];
  exceeded: boolean;
}

/** Keep whole blocks until the UTF-8 text budget is reached, then truncate the boundary block. */
export function enforceParseTextBudget(blocks: readonly SourceBlock[], maxBytes: number = PARSE_LIMITS.maxTextBytes): TextBudgetResult {
  let used = 0;
  let exceeded = false;
  const kept: SourceBlock[] = [];
  for (const block of blocks) {
    const bytes = Buffer.byteLength(block.text, 'utf8');
    if (used + bytes <= maxBytes) {
      kept.push(block);
      used += bytes;
      continue;
    }
    exceeded = true;
    const remaining = maxBytes - used;
    if (remaining > 0) {
      const sliced = Buffer.from(block.text, 'utf8').subarray(0, remaining).toString('utf8');
      kept.push({ ...block, text: sliced, needsReview: true });
      used = maxBytes;
    }
    break;
  }
  return { blocks: kept, exceeded };
}
