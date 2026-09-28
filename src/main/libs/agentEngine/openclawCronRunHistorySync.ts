import { OpenClawCronRunMetadataKey } from '../../../shared/cowork/openclawCronSessionKey';
import type { CoworkMessage } from '../../coworkStore';
import {
  extractGatewayHistoryEntries,
  shouldSuppressHeartbeatText,
} from '../openclawHistory';
import {
  isCronPromptCoveredBy,
  isPendingScheduledTaskRunEntry,
  isSameHistoryEntry,
  type ReconciledConversationEntry,
} from './openclawConversationReconciliation';

export type CronRunHistoryEntry = ReconciledConversationEntry;

export type CronRunLocalHistoryEntry = CronRunHistoryEntry & {
  id: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
};

export const getCronRunHistorySessionKey = (metadata: unknown): string | null => {
  if (!isRecord(metadata)) return null;
  const value = metadata[OpenClawCronRunMetadataKey.SessionKey];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
};

export const getCronRunHistoryEntryIndex = (metadata: unknown): number | null => {
  if (!isRecord(metadata)) return null;
  const value = metadata[OpenClawCronRunMetadataKey.EntryIndex];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
};

const withCronRunHistoryMetadata = (
  entry: CronRunHistoryEntry,
  sessionKey: string,
  entryIndex: number,
): CronRunHistoryEntry => ({
  ...entry,
  metadata: {
    ...(entry.metadata ?? {}),
    [OpenClawCronRunMetadataKey.SessionKey]: sessionKey,
    [OpenClawCronRunMetadataKey.EntryIndex]: entryIndex,
  },
});

export const buildCronRunHistoryEntries = (
  historyMessages: unknown[],
  sessionKey: string,
): CronRunHistoryEntry[] => {
  const entries: CronRunHistoryEntry[] = [];

  for (const entry of extractGatewayHistoryEntries(historyMessages)) {
    const role = entry.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const text = entry.text.trim();
    if (!text || shouldSuppressHeartbeatText(role, text)) continue;

    let metadata: Record<string, unknown> | undefined;
    if (role === 'assistant' && (entry.usage || entry.model)) {
      metadata = {};
      if (entry.usage) {
        metadata.usage = {
          ...(entry.usage.input != null && { inputTokens: entry.usage.input }),
          ...(entry.usage.output != null && { outputTokens: entry.usage.output }),
        };
      }
      if (entry.model) {
        metadata.model = entry.model;
      }
    }

    entries.push(withCronRunHistoryMetadata({
      role,
      text,
      ...(metadata && { metadata }),
      ...(entry.timestamp != null && { timestamp: entry.timestamp }),
    }, sessionKey, entries.length));
  }

  return entries;
};

export const buildCronRunLocalHistoryEntries = (
  messages: CoworkMessage[],
): CronRunLocalHistoryEntry[] => {
  return messages
    .filter((message) => message.type === 'user' || message.type === 'assistant')
    .map((message) => ({
      id: message.id,
      role: message.type as 'user' | 'assistant',
      text: message.content.trim(),
      metadata: isRecord(message.metadata) ? message.metadata : undefined,
      timestamp: message.timestamp,
    }))
    .filter((entry) => entry.text && !shouldSuppressHeartbeatText(entry.role, entry.text));
};

export const hasCronRunHistoryForSession = (
  messages: CoworkMessage[],
  sessionKey: string,
): boolean => {
  return messages.some((message) => getCronRunHistorySessionKey(message.metadata) === sessionKey);
};

export const isLocalConversationCoveredByCronHistory = (
  localEntries: ReadonlyArray<{ role: 'user' | 'assistant'; text: string }>,
  authoritativeEntries: ReadonlyArray<CronRunHistoryEntry>,
): boolean => {
  if (localEntries.length > authoritativeEntries.length) return false;

  let authIdx = 0;
  for (const local of localEntries) {
    let matched = false;
    while (authIdx < authoritativeEntries.length) {
      const authoritative = authoritativeEntries[authIdx++];
      if (isSameHistoryEntry(local, authoritative)) {
        matched = true;
        break;
      }
    }
    if (!matched) return false;
  }
  return true;
};

export const shouldReplaceLocalConversationWithCronHistory = (
  localEntries: ReadonlyArray<CronRunLocalHistoryEntry>,
  authoritativeEntries: ReadonlyArray<CronRunHistoryEntry>,
  sessionKey: string,
): boolean => {
  const hasOtherCronRunHistory = localEntries.some((entry) => {
    const importedSessionKey = getCronRunHistorySessionKey(entry.metadata);
    return Boolean(importedSessionKey && importedSessionKey !== sessionKey);
  });

  return !hasOtherCronRunHistory
    && isLocalConversationCoveredByCronHistory(localEntries, authoritativeEntries);
};

export const findCronRunHistoryLocalMatch = (
  authoritative: CronRunHistoryEntry,
  localEntries: ReadonlyArray<CronRunLocalHistoryEntry>,
  usedLocalMessageIds: ReadonlySet<string>,
  sessionKey: string,
): CronRunLocalHistoryEntry | undefined => {
  return localEntries.find((entry) => {
    if (usedLocalMessageIds.has(entry.id)) return false;
    const importedSessionKey = getCronRunHistorySessionKey(entry.metadata);
    if (importedSessionKey && importedSessionKey !== sessionKey) return false;
    if (isSameHistoryEntry(entry, authoritative)) return true;

    // run 一开始 app 就把任务提示词作为一条 user 消息写进了会话（裸提示词），
    // 而引擎回灌的同一条带着 `[cron:<id> <name>]` 前缀、时间块和无人值守前言。
    // 精确比对认不出这是同一条，于是每轮 run 都会在会话里并排留下两条 user
    // 消息 —— 渲染层剥掉 `[cron:…]` 前缀后两条长得一模一样，用户看到的就是
    // 「任务消息发了两遍」。按提示词本体认；命中后调用方只合并 metadata、
    // 保留提前表面的那条，正是想要的「只显示一条」。
    return entry.role === authoritative.role
      && isPendingScheduledTaskRunEntry(entry)
      && isCronPromptCoveredBy(authoritative.text, entry.text);
  });
};

export const findCronRunHistoryLocalIndexMatch = (
  authoritative: CronRunHistoryEntry,
  localEntries: ReadonlyArray<CronRunLocalHistoryEntry>,
  usedLocalMessageIds: ReadonlySet<string>,
  sessionKey: string,
): CronRunLocalHistoryEntry | undefined => {
  const authoritativeIndex = getCronRunHistoryEntryIndex(authoritative.metadata);
  if (authoritativeIndex === null) return undefined;

  return localEntries.find((entry) => (
    !usedLocalMessageIds.has(entry.id)
    && entry.role === authoritative.role
    && getCronRunHistorySessionKey(entry.metadata) === sessionKey
    && getCronRunHistoryEntryIndex(entry.metadata) === authoritativeIndex
  ));
};
