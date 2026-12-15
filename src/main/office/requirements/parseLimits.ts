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

/** Slice at most maxBytes of UTF-8 without leaving a partial trailing character. */
function utf8Prefix(bytes: Buffer, maxBytes: number): string {
  let end = Math.min(bytes.length, Math.max(0, Math.floor(maxBytes)));
  if (end > 0 && end < bytes.length) {
    let start = end - 1;
    while (start >= 0 && (bytes[start] & 0xc0) === 0x80) start--;
    if (start >= 0) {
      const lead = bytes[start];
      const width = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
      if (end - start < width) end = start;
    }
  }
  return Buffer.from(bytes.subarray(0, end)).toString('utf8');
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
    const remaining = Math.max(0, Math.floor(maxBytes - used));
    if (remaining > 0) {
      const sliced = utf8Prefix(Buffer.from(block.text, 'utf8'), remaining);
      kept.push({ ...block, text: sliced, needsReview: true });
      used += Buffer.byteLength(sliced, 'utf8');
    }
    break;
  }
  return { blocks: kept, exceeded };
}
