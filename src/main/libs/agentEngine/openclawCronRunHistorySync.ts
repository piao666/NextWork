import { OpenClawCronRunMetadataKey } from '../../../shared/cowork/openclawCronSessionKey';
import type { CoworkMessage } from '../../coworkStore';
import {
  extractGatewayHistoryEntries,
  shouldSuppressHeartbeatText,
} from '../openclawHistory';
import {
  isCronRunPromptEntryFor,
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
    const isFinalAssistant = role === 'assistant' && Boolean(entry.usage || entry.model);
    if (isFinalAssistant) {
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
    } else if (role === 'assistant') {
      // [回归修复] 2026-10-21：引擎转录中的中间旁白（工具调用间隙的 agent
      // 自言自语）不带 model/usage 元数据。标记为 isThinking 让渲染层折叠——
      // 否则用户在最终结果后面看到多余的执行过程消息（历史 bug #216 同族）。
      metadata = { isThinking: true };
    }

    entries.push(withCronRunHistoryMetadata({
      role,
      text,
      ...(metadata && { metadata }),
      ...(entry.timestamp != null && { timestamp: entry.timestamp }),
    }, sessionKey, entries.length));
  }

  // 诊断日志：引擎 chat.history 里**没带 timestamp** 的条目数。
  //
  // 这些条目往下走到 coworkStore.replaceConversationMessages 时，「权威侧时间戳」这一级
  // 是空的，只能靠「本地同内容消息」回填；**首次出现的内容**回填不了，就会和同批其余的
  // 消息共用一次 `now` —— 整批 created_at 完全相同，渲染层的本轮耗时（turn 起点与终点
  // 相减）因此恒为 0s。2026-09-28 用户实机在会话 f26561a6（[定时] 科技早报）看到
  // 「已完成 · 0s」并报「这块时间也不对」，而同一会话更早那批的时间戳是正常递增的，
  // 差别只可能在引擎这批 history 有没有带 timestamp —— 线上日志原本不打这个字段，
  // 在此埋点，下一次复现即可直接判定。
  // 只在真的缺时才打，正常情况（引擎带了时间戳）一条不打。
  const entriesMissingTimestamp = entries.filter((entry) => entry.timestamp == null);
  if (entriesMissingTimestamp.length > 0) {
    console.log(
      '[CronHistorySync] gateway history entries carried no timestamp; they cannot seed the turn timer.',
      `SessionKey ${sessionKey}.`,
      `Missing ${entriesMissingTimestamp.length} of ${entries.length}.`,
      `Roles: ${entriesMissingTimestamp.map((entry) => entry.role).join(', ')}.`,
    );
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
  // 精确匹配（role+text 全等）维持从头的既有顺序：同文消息按落库顺序逐条消费。
  const exact = localEntries.find((entry) => {
    if (usedLocalMessageIds.has(entry.id)) return false;
    const importedSessionKey = getCronRunHistorySessionKey(entry.metadata);
    if (importedSessionKey && importedSessionKey !== sessionKey) return false;
    return isSameHistoryEntry(entry, authoritative);
  });
  if (exact) return exact;

  // run 一开始 app 就把任务提示词作为一条 user 消息写进了会话（裸提示词），
  // 而引擎回灌的同一条带着 `[cron:<id> <name>]` 前缀、时间块和无人值守前言。
  // 精确比对认不出这是同一条，于是每轮 run 都会在会话里并排留下两条 user
  // 消息 —— 渲染层剥掉 `[cron:…]` 前缀后两条长得一模一样，用户看到的就是
  // 「任务消息发了两遍」。按提示词本体认；命中后调用方只合并 metadata、
  // 保留提前表面的那条，正是想要的「只显示一条」。
  //
  // 判据必须带「权威条真的带 `[cron:…]` 前缀」这一条：任务提示词常常就是一句
  // 普通话（钉钉那个 job 的提示词是「你好」），不带前缀的宽松比对会把会话里
  // 用户手打的同文消息当成回灌条，进而把本地那条合成条按它的正文覆盖。
  //
  // 2026-11-09 e3f78708 定案：宽松支路必须从**尾部**往前认。引擎 cron started
  // 事件不带 runId，pending 落库时多数还没有 runKey；同一个 job 每轮的裸
  // 提示词又一字不差（实测 65 字 ×21 条），从头扫会让**最早**那条僵尸 pending
  // 被本轮权威条认领 —— 17:20 轮的 sync 抢走 03:22 那条，runKey+entryIndex
  // 写到错的消息上，下一趟 match=indexed 再按 (key, 0) 跨轮命中，
  // updateMessage 覆盖正文（不改 created_at）→ 内容与时间/key 错位，
  // 运行历史弹窗切片随之串轮。本轮刚跑完，本轮 surface 的 pending 一定是
  // **最新**那条 —— 尾部优先。
  for (let index = localEntries.length - 1; index >= 0; index -= 1) {
    const entry = localEntries[index];
    if (usedLocalMessageIds.has(entry.id)) continue;
    const importedSessionKey = getCronRunHistorySessionKey(entry.metadata);
    if (importedSessionKey && importedSessionKey !== sessionKey) continue;
    if (
      entry.role === authoritative.role
      && isPendingScheduledTaskRunEntry(entry)
      && isCronRunPromptEntryFor(authoritative.text, entry.text)
    ) {
      return entry;
    }
  }
  return undefined;
};

/**
 * 按引擎写入的 entryIndex 认同一条历史消息。
 *
 * 「定时任务已发起」那类合成条（pending）不参与：它的 entryIndex 只是某次
 * match=local 合并 metadata 时被顺手写上去的，正文是 app 自己写的裸提示词，
 * 不是引擎的条目。让它进这个匹配，同一轮 run 的第二次同步就会把它当成引擎条
 * 无条件覆盖正文 —— 2026-11-05 实机：18:13:48 先 `match=local`，18:13:49 同一
 * 条又 `match=indexed`，66 字的裸提示词被换成 4945 字的包装版落库。
 */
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
    && !isPendingScheduledTaskRunEntry(entry)
    && entry.role === authoritative.role
    && getCronRunHistorySessionKey(entry.metadata) === sessionKey
    && getCronRunHistoryEntryIndex(entry.metadata) === authoritativeIndex
  ));
};
