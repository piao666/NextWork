import type { LocalKbEvent, LocalKbSplitPart, LocalKbSplitSuggestion } from '../../../../shared/docClassify/constants';
import { type ChatClient, chatJson } from './llm';
import { splitPrompt, SYSTEM } from './prompts';
import { valueError } from './pyCompat';
import type { Doc } from './types';

export const SPLIT_DOCUMENT_THRESHOLD = 25;
export const SPLIT_MODEL_TAG = 'split_event';

const SplitDecision = {
  Keep: '不拆',
  Split: '拆',
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** onestep.py split_replacements：新事至少两篇，每篇必须恰好出现一次。 */
function splitReplacements(
  response: unknown, event: LocalKbEvent, documentIds: string[],
): LocalKbSplitSuggestion | null {
  if (isRecord(response) && response.决定 === SplitDecision.Keep && Object.keys(response).length === 1) return null;
  if (!isRecord(response) || response.决定 !== SplitDecision.Split || Object.keys(response).length !== 3
    || !Array.isArray(response.新事) || !Array.isArray(response.保留)) {
    throw valueError('输出必须是决定为不拆，或决定为拆且含新事和保留数组');
  }
  const unusedIds = new Set(documentIds);
  const takeIds = (indices: unknown[]): string[] => indices.map((index) => {
    if (typeof index !== 'number' || !Number.isInteger(index) || !unusedIds.delete(documentIds[index])) {
      throw valueError('每个输入文档编号必须恰好出现一次');
    }
    return documentIds[index];
  });
  const parts: LocalKbSplitPart[] = response.新事.map((part: unknown) => {
    if (!isRecord(part) || Object.keys(part).length !== 3
      || typeof part.名称 !== 'string' || !part.名称.trim()
      || typeof part.说明 !== 'string' || !part.说明.trim()
      || !Array.isArray(part.文档) || part.文档.length < 2) {
      throw valueError('每件新事必须有非空名称和说明，至少包含两个文档编号');
    }
    return { name: part.名称.trim(), desc: part.说明.trim(), documentIds: takeIds(part.文档), keepOriginal: false };
  });
  if (response.保留.length) {
    parts.push({ name: event.name, desc: event.desc, documentIds: takeIds(response.保留), keepOriginal: true });
  }
  if (parts.length < 2) throw valueError('拆后必须至少有两件事');
  if (unusedIds.size) throw valueError('每个输入文档编号必须恰好出现一次');
  return { eventId: event.id, parts };
}

export async function reviewSplit(
  event: LocalKbEvent, category: string, docs: Doc[], documentIds: string[], chat: ChatClient, signal: AbortSignal,
): Promise<LocalKbSplitSuggestion | null> {
  let suggestion: LocalKbSplitSuggestion | null = null;
  await chatJson({
    chat, prompt: splitPrompt(category, event, docs), system: SYSTEM, tag: SPLIT_MODEL_TAG, signal,
    maxTokens: 16000, retries: 1,
    check: (response) => { suggestion = splitReplacements(response, event, documentIds); },
  });
  return suggestion;
}
