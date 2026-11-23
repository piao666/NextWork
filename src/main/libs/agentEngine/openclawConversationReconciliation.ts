import * as path from 'path';

import { OpenClawCronRunMetadataKey } from '../../../shared/cowork/openclawCronSessionKey';

export type ReconciledConversationEntry = {
  role: 'user' | 'assistant';
  text: string;
  metadata?: Record<string, unknown>;
  timestamp?: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
};

const normalizeLocalMediaPathKey = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\\/g, '/').toLowerCase();
};

export const getLocalMediaAttachmentsKey = (metadata: unknown): string => {
  if (!isRecord(metadata) || !Array.isArray(metadata.localMediaAttachments)) {
    return '';
  }
  return metadata.localMediaAttachments
    .map((item) => {
      if (!isRecord(item)) return '';
      const localPath = normalizeLocalMediaPathKey(item.localPath);
      if (!localPath) return '';
      const mimeType = typeof item.mimeType === 'string' ? item.mimeType.trim().toLowerCase() : '';
      return `${localPath}\x1e${mimeType}`;
    })
    .filter(Boolean)
    .sort()
    .join('\x1f');
};

export const buildGatewayMediaMetadata = (
  entry: { mediaAttachments?: Array<{ localPath: string; mimeType?: string }> },
): Record<string, unknown> | undefined => {
  const attachments = entry.mediaAttachments
    ?.map((attachment) => {
      const localPath = attachment.localPath.trim();
      if (!localPath) return null;
      const mimeType = attachment.mimeType?.trim();
      return {
        localPath,
        ...(mimeType ? { mimeType } : {}),
        name: path.basename(localPath),
      };
    })
    .filter((attachment): attachment is { localPath: string; mimeType?: string; name: string } => attachment !== null);

  return attachments?.length ? { localMediaAttachments: attachments } : undefined;
};

export const isSameHistoryEntry = (
  left: { role: 'user' | 'assistant'; text: string },
  right: { role: 'user' | 'assistant'; text: string },
): boolean => left.role === right.role && left.text === right.text;

export const isSameReconciledEntry = (
  left: { role: 'user' | 'assistant'; text: string; metadata?: Record<string, unknown> },
  right: { role: 'user' | 'assistant'; text: string; metadata?: Record<string, unknown> },
): boolean => {
  return isSameHistoryEntry(left, right)
    && getLocalMediaAttachmentsKey(left.metadata) === getLocalMediaAttachmentsKey(right.metadata);
};

const historyEntryKey = (entry: { role: 'user' | 'assistant'; text: string }): string => {
  return `${entry.role}\x1f${entry.text}`;
};

const isValidMessageTimestamp = (value: unknown): value is number => {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
};

export const applyLocalTimestampsToEntries = (
  entries: ReconciledConversationEntry[],
  localEntries: ReadonlyArray<{ role: 'user' | 'assistant'; text: string; timestamp?: number }>,
): ReconciledConversationEntry[] => {
  const localTimestamps = new Map<string, number[]>();
  for (const entry of localEntries) {
    if (!isValidMessageTimestamp(entry.timestamp)) continue;
    const key = historyEntryKey(entry);
    const timestamps = localTimestamps.get(key) ?? [];
    timestamps.push(entry.timestamp);
    localTimestamps.set(key, timestamps);
  }

  return entries.map((entry) => {
    if (isValidMessageTimestamp(entry.timestamp)) {
      return entry;
    }
    const timestamps = localTimestamps.get(historyEntryKey(entry));
    const timestamp = timestamps?.shift();
    return timestamp != null ? { ...entry, timestamp } : entry;
  });
};

/**
 * 本地独有的「定时任务已发起」消息的标记位。
 *
 * cron 的 run 一开始，app 就把任务的提示词作为一条 user 消息写进目标会话；
 * 引擎的 IM transcript 里没有对应项（任务不是在 IM 里发的，delivery mirror
 * 只带结果），所以尾部对齐永远匹配不上它，全量替换会把用户刚看到的任务消息
 * 在跑完后抹掉。带上这个标记，reconcile 会把它并回结果之前。
 */
export const PENDING_SCHEDULED_TASK_RUN_FLAG = 'pendingScheduledTaskRun';

export const isPendingScheduledTaskRunEntry = (
  entry: { role: 'user' | 'assistant'; metadata?: Record<string, unknown> },
): boolean => {
  return entry.role === 'user'
    && Boolean(entry.metadata && entry.metadata[PENDING_SCHEDULED_TASK_RUN_FLAG]);
};

/**
 * 读 pending/合并条 metadata 里的 run 级 key（`openclawCronRunSessionKey`，
 * 形态 `cron:<jobId>:run:<runId>`，与 resolveOpenClawCronRunHistoryKey 同源）。
 * pending 的生命周期判定全靠它 —— run 还在飞、还是早已收口。
 */
const readCronRunMetadataKey = (metadata: Record<string, unknown> | undefined): string | null => {
  const value = metadata?.[OpenClawCronRunMetadataKey.SessionKey];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
};

export type MergePendingScheduledTaskRunOptions = {
  /**
   * 判一条 pending 的 run 是否仍在飞行中（started 之后、finished 收口之前）。
   * 回调收到 metadata 里的 run 级 key；runKey 为 null（无法判定归属 run）时
   * 调用方应返回 false —— 判不出活跃就当不活跃，宁可少插一条也不养僵尸。
   * 不传整个 options 时维持旧行为（全部插回），供历史调用方与回归测试使用。
   *
   * ⚠️ **runKey 为 null 是常态，不是异常**（2026-11-11 本机现场定案）。
   * 引擎的 cron `started` 事件**不带 runId**，sessionKey 又常是 legacy 写法
   * `cron:<jobId>`（没有 `:run:` 段）—— `resolveOpenClawCronRunHistoryKey`
   * 两条路都拿不到 runId，pending 条的 metadata 里因此没有
   * `openclawCronRunSessionKey`。按「null 就返回 false」处理，这一轮的唤醒条
   * 会在 run 中途的任何一次 full replace 里被当成僵尸条抹掉，随后 reconcile
   * 闸③「no wake message in the run window」早退 —— 失败播报一个字都落不进去。
   *
   * 所以回调多了第二个参数 `timestamp`（pending 条的落库时刻）：调用方在
   * runKey 缺席时改用会话级兜底（本轮 run 在飞 + 条不早于起跑时刻）。
   */
  isRunActive?: (runKey: string | null, timestamp: number | undefined) => boolean;
};

/**
 * OpenClaw 写进 run 会话历史时会先把 cron 提示词包成 `[cron:<id> <name>] <prompt>`，
 * 再追加 "Current time: …" 时间块和无人值守前言。
 */
const CRON_PROMPT_PREFIX_RE = /^\s*\[cron:[^\]\n]*\]\s*/;

/**
 * 权威条目是否就是这段提示词本身（只是被引擎加了包装）。
 *
 * app 提前表面的那条只有裸提示词，而引擎回灌的同一条带着路由前缀、时间块和
 * 前言，精确比对永远对不上 —— 同一轮 run 会因此在同一会话里并排留下两条 user
 * 消息，渲染层剥掉 `[cron:…]` 前缀后两条长得一模一样，用户看到的就是「发了两遍」。
 * 比对前先剥掉路由前缀，再看权威条是不是以这段提示词开头（后面跟换行或结束）。
 */
export const isCronPromptCoveredBy = (authoritativeText: string, prompt: string): boolean => {
  const stripped = authoritativeText.replace(CRON_PROMPT_PREFIX_RE, '');
  const trimmed = prompt.trim();
  if (!trimmed || !stripped.startsWith(trimmed)) return false;
  const next = stripped.charAt(trimmed.length);
  return next === '' || next === '\n';
};

/** 本段文本是否带引擎的 cron 路由前缀（即确实是回灌条，而不是普通 user 消息）。 */
export const hasCronPromptPrefix = (text: string): boolean => CRON_PROMPT_PREFIX_RE.test(text);

/**
 * 权威条目是不是「引擎回灌的**同一轮**定时任务消息」。
 *
 * 比 isCronPromptCoveredBy 多一条硬条件：权威条必须真的带 `[cron:…]` 前缀。
 * 只按「文本以提示词开头」认，会把会话里任何一条同文的普通 user 消息当成回灌条
 * —— 2026-11-05 实机就是如此：任务提示词「你好」与两小时前用户手打的「你好」
 * 一字不差，pending 条因此被判「已在权威里」，紧随其后的 full replace 把任务
 * 消息整条抹掉，钉钉私聊里只剩 assistant 的问候。
 */
export const isCronRunPromptEntryFor = (authoritativeText: string, prompt: string): boolean => {
  return hasCronPromptPrefix(authoritativeText)
    && isCronPromptCoveredBy(authoritativeText, prompt);
};

/**
 * 这一对条目是不是「同一条定时任务消息的两种长相」——一边是 app 提前表面的
 * 裸提示词（pending 条），另一边是引擎回灌的 `[cron:…]` 包装条。
 *
 * 对齐路径必须认这个等价，否则 channel 会话永远「不同步」：
 *
 *   - 本地：`pendingScheduledTaskRun` 条，正文是裸提示词（「你好」）；
 *   - 权威：`chat.history` 同一条，正文是 `[cron:…] 你好\n\nCurrent time: …`
 *     + 无人值守前言（实测 4945 字）。
 *
 * `findTailAlignment` 拿 role+text 严格 `===` 比对，两边永远不等 → 对齐点
 * 退到 -1 → 走 `full replace` → `notifySessionsChanged` → renderer
 * `reloadActive` 重拉整段消息 + 侧栏索引。2026-11-05 实机（诊断包 969d0d7b）：
 * 该会话 975 次 reconcile 里 633 次 full replace + 593 次 tail replace，
 * 11:12:20 那一秒就连着 3 次替换、3 次重载 —— 用户看到的就是界面频繁抖动闪烁。
 */
const isPendingCronEquivalent = (
  left: { role: 'user' | 'assistant'; text: string; metadata?: Record<string, unknown> },
  right: { role: 'user' | 'assistant'; text: string; metadata?: Record<string, unknown> },
): boolean => {
  // 只在「恰好一边是 pending 条」时启用：两边都不是 pending 时这层等价没有
  // 依据，交给 isSameHistoryEntry 的严格比对。
  const leftPending = isPendingScheduledTaskRunEntry(left);
  const rightPending = isPendingScheduledTaskRunEntry(right);
  if (leftPending === rightPending) return false;
  const pending = leftPending ? left : right;
  const other = leftPending ? right : left;
  if (pending.role !== other.role) return false;

  // 只认「pending 正文是裸提示词、另一边是带 `[cron:…]` 前缀的回灌条」这一个
  // 方向。前缀硬条件必须有：任务提示词常常就是一句普通话，与用户手打的同文
  // 普通消息一字不差，不带前缀就会把两条不相干的消息判成同一条。存量混合态
  // （2026-11-05 之前 pending 正文曾被覆盖成引擎包装全文）与权威条**严格相等**，
  // 已由 isSameHistoryEntry 先收掉，不走这里。
  return isCronRunPromptEntryFor(other.text, pending.text);
};

/** `isSameHistoryEntry` + 「引擎 cron 包装条 ≡ 本地裸提示词 pending 条」。 */
export const isSameHistoryEntryWithCronWrapper = (
  left: { role: 'user' | 'assistant'; text: string; metadata?: Record<string, unknown> },
  right: { role: 'user' | 'assistant'; text: string; metadata?: Record<string, unknown> },
): boolean => {
  return isSameHistoryEntry(left, right) || isPendingCronEquivalent(left, right);
};

/** `isSameReconciledEntry`（含本地媒体附件比对）的 cron 包装等价版本。 */
export const isSameReconciledEntryWithCronWrapper = (
  left: { role: 'user' | 'assistant'; text: string; metadata?: Record<string, unknown> },
  right: { role: 'user' | 'assistant'; text: string; metadata?: Record<string, unknown> },
): boolean => {
  return isSameHistoryEntryWithCronWrapper(left, right)
    && getLocalMediaAttachmentsKey(left.metadata) === getLocalMediaAttachmentsKey(right.metadata);
};

/**
 * 把本地独有的「定时任务已发起」条目并回权威结果里。
 *
 * 两个分支，判据都只看 pending 标记自身，不拿正文去和历史消息比：
 *
 *   1. 权威里有**引擎回灌的同一条**（带 `[cron:…]` 前缀且覆盖这段提示词）：
 *      原地把它换成 pending 条 —— 保留 app 提前表面的裸提示词正文，同时把权威
 *      条目的 metadata（model/usage/entryIndex…）并过来，后续 index 匹配继续生效。
 *   2. 权威里没有回灌条（投递到 IM 的 run，历史里本来就没有任务消息）：把 pending
 *      条插在最后一条 assistant 之前 —— 任务消息在时间上先于它触发的结果。
 *
 * 幂等：同一条 pending 只会消费一条回灌条，调用多次结果一致。
 *
 * 2026-11-05 修正：早先的判据是「role+text 已在权威里」或「权威里有以这段文本
 * 开头的消息」，两者都不带前缀硬条件。任务提示词「你好」与两小时前用户手打的
 * 「你好」一字不差，pending 条因此被判「已在」，紧随其后的 `[Reconcile]
 * full replace` 把任务消息整条抹掉，钉钉私聊里只剩 assistant 的问候。用户看到
 * 的现象就是「定时任务投递成功，但任务指令没出现在会话里」。
 */
export const mergePendingScheduledTaskRunEntries = (
  authoritative: ReadonlyArray<ReconciledConversationEntry>,
  local: ReadonlyArray<ReconciledConversationEntry>,
  options?: MergePendingScheduledTaskRunOptions,
): ReconciledConversationEntry[] => {
  const pending = local.filter(isPendingScheduledTaskRunEntry);
  if (pending.length === 0) return [...authoritative];

  const consumed = new Set<ReconciledConversationEntry>();
  const merged = authoritative.map((auth) => {
    const authRunKey = readCronRunMetadataKey(auth.metadata);
    const cover = pending.find((entry) => !consumed.has(entry)
      && entry.role === auth.role
      && (
        isCronRunPromptEntryFor(auth.text, entry.text)
        // 权威里这条本身就是上一趟合并留下的 pending 条（标记还在、正文已是裸提示词）：
        // 认它，函数才幂等 —— 否则同一份输入再跑一次会把这条当成「缺的」再插一遍。
        || (isPendingScheduledTaskRunEntry(auth) && auth.text.trim() === entry.text.trim())
        // 上一趟合并已消费（flag 已摘、runKey 已并进来）的条：按 runKey 认，
        // 同一轮 run 的 key 全局唯一，不会再认到别的条上。
        || (authRunKey != null && authRunKey === readCronRunMetadataKey(entry.metadata))
      ));
    if (!cover) return auth;
    consumed.add(cover);
    const timestamp = cover.timestamp ?? auth.timestamp;
    // pending 被权威回灌条消费后，flag 必须摘掉 —— 这是 2026-11-06 定案的
    // 「flag 永生」风暴根因之一：合并方向是 auth.metadata + cover.metadata，
    // cover 的 pendingScheduledTaskRun 会传染给权威条；等这条滚出 gateway 窗口，
    // 它就成了本地独有的「僵尸 pending」，missing 分支每轮 poll 都把它整条插回
    // （诊断包 969d0d7b：local 50 = auth 37 + 13 条僵尸，alignIdx 恒 -1，
    // 每秒一次 full replace → renderer reloadActive，即钉钉 PC 端界面频繁抖动）。
    // 只有带 runKey 的 pending 才摘：无 runKey 的旧条摘了 flag 后失去幂等锚
    //（runKey 认不出去），下一趟会被当成「缺的」再插一遍 —— 保留旧语义。
    const coverRunKey = readCronRunMetadataKey(cover.metadata);
    const mergedMetadata: Record<string, unknown> = { ...(auth.metadata ?? {}), ...(cover.metadata ?? {}) };
    if (coverRunKey != null) delete mergedMetadata[PENDING_SCHEDULED_TASK_RUN_FLAG];
    return {
      ...auth,
      text: cover.text,
      metadata: mergedMetadata,
      ...(timestamp != null ? { timestamp } : {}),
    };
  });

  const missing = pending.filter((entry) => {
    if (consumed.has(entry)) return false;
    // 只插回「run 还在飞行中」的 pending：started 之后、finished 收口之前，
    // 引擎的 delivery mirror 可能还没 flush 进权威转录，本地这条是用户此刻
    // 唯一能看到任务已发起的凭证。run 已收口的（含历史遗留的僵尸条）不再
    // 插回 —— 下一次 full replace 自然把它收敛掉，对齐点从 -1 回到真实值。
    // 2026-11-06 实机（诊断包 969d0d7b）：13 条早已 finished 的僵尸 pending
    // 每轮无条件插回，钉钉 PC 端抖了一整天。
    if (
      options?.isRunActive
      && !options.isRunActive(readCronRunMetadataKey(entry.metadata), entry.timestamp)
    ) {
      return false;
    }
    return true;
  });
  if (missing.length === 0) return merged;

  const lastAssistantIdx = merged.findLastIndex((entry) => entry.role === 'assistant');
  if (lastAssistantIdx < 0) return [...merged, ...missing];
  return [
    ...merged.slice(0, lastAssistantIdx),
    ...missing,
    ...merged.slice(lastAssistantIdx),
  ];
};

/**
 * 「本地 = 权威 + 唤醒条 + 本地独有尾部」是否已经同步（2026-11-12 方案 A）。
 *
 * IM 播报型（announce）cron 镜像会话里，本地与网关权威之间存在**结构性**差异，
 * 且这个差异永远不会收敛：
 *
 *   1. **唤醒条**：每轮 run 开始 app 把任务提示词 surface 成 user 消息
 *      （pendingScheduledTaskRun 标记）。任务指令不是在 IM 里发的，引擎的
 *      IM transcript 里永远没有对应项（delivery mirror 只带结果）——本地恒多。
 *   2. **本地独有尾部**：半截的 streaming/thinking 条（run 死后 isFinal 永远
 *      false）、或刚从别的通道写进来的消息，权威里同样没有对应项。
 *
 * 旧判据（长度相等 + 逐条严格比对）对这种形态永远判「不同步」→ 每次对账都走
 * full replace 整窗重写（DELETE 全部 user/assistant 再重插）→ notifySessionsChanged
 * → renderer reloadActive。2026-11-12 钉钉私聊现场（诊断包 b697a64e）：唤醒条
 * 让 user 锚匹配全灭、对齐点 -1，17:36 一次 full replace 把本地 100 条洗成权威的
 * 43 条 —— 10:14 之后所有 user 消息（含唤醒条）全没了，assistant/system 失去
 * user 分轮，buildConversationTurns 把它们归并进同一个 orphan turn 堆成一块；
 * 剩下的一条本地独有 thinking 尾巴再让此后每 10 秒一次 full replace
 * （local 44 → auth 43, alignIdx 0, preservedLocalTail 1）刮一整晚的风暴。
 *
 * 判稳口径（三步）：
 *   1. 滤掉唤醒条，得到可比视图 —— 唤醒条是 app 自己写的结构性差异，不算分歧；
 *   2. 从可比视图尾部剥掉「权威里找不到对应项」的连续独有条 —— full replace
 *      的 collectLocalOnlyTailEntries 分支本来就把这类尾巴原样保留
 *      （preservedLocalTail），既然替换后的内容与替换前一模一样，这次替换
 *      就是纯重写：唯一的效果是 renderer 重载抖动。容忍它 = 判稳跳过；
 *   3. 剥完之后剩余部分必须与权威**逐条**（含 cron 包装等价、媒体附件键）全等
 *      —— 权威的全部内容都在本地，且本地多出来的只有上面两类被认可的差异。
 *
 * 不满足时的形态（本地比权威多老前缀、权威有本地缺的新条等）交回原有
 * tail replace / full replace 路径，语义不变。唤醒条的插回/合并仍由
 * mergePendingScheduledTaskRunEntries 按原有口径（isRunActive 闸）负责。
 */
export const isInSyncToleratingCronWakeAndLocalTail = (
  localEntries: ReadonlyArray<ReconciledConversationEntry>,
  authEntries: ReadonlyArray<ReconciledConversationEntry>,
): boolean => {
  if (authEntries.length === 0) return false;

  const authKeys = new Set(authEntries.map((entry) => historyEntryKey(entry)));

  // 1. 滤掉唤醒条（app 自己 surface 的结构性差异），以及**本地独有且带
  //    cron run 标记**的条目（见 collectLocalOnlyCronRunEntries：投递失败的
  //    cron 轮产出只存在于本地，权威转录里永远没有对应项）。这两类都是
  //    结构性差异，不是分歧；不忍它们会导致「替换后的内容与替换前一模一样，
  //    却每 10 秒重写一次 + renderer 重载」的抖动风暴。
  const comparable = localEntries.filter(
    (entry) => !isPendingScheduledTaskRunEntry(entry)
      && !(readCronRunMetadataKey(entry.metadata) != null
        && !authKeys.has(historyEntryKey(entry))),
  );
  if (comparable.length < authEntries.length) return false;

  // 2. 从尾部剥掉连续的本地独有条（与 collectLocalOnlyTailEntries 同口径：
  //    role+text 在权威全集里找不到对应项就继续剥）。
  let end = comparable.length;
  while (end > 0 && !authKeys.has(historyEntryKey(comparable[end - 1]))) {
    end -= 1;
  }

  // 3. 剥掉独有尾巴后，剩余部分必须与权威逐条全等（含 cron 包装等价）。
  if (end !== authEntries.length) return false;
  return authEntries.every((entry, idx) =>
    isSameReconciledEntryWithCronWrapper(comparable[idx], entry),
  );
};

/**
 * 本地独有的**尾部**条目 —— 从本地末尾往前连续收集「gateway 窗口里没有对应项」
 * 的消息，遇到第一个能对上的就停。
 *
 * 为什么需要它（2026-10-13 客户机实证）：channel 会话的对账是「拿 gateway 的
 * chat.history 覆盖本地」，而当 gateway 窗口与本地完全对不上时走 full replace，
 * 本地比窗口多出来的内容会被整段抹掉。客户机的现场是
 * `[Reconcile] full replace — local: 237 → auth: 50`：用户在同一个会话里点了
 * 「重试」，那一轮的产出走的是 `lobsterai: webchat` 通道，永远不在钉钉 session
 * 的 gateway history 里 —— 于是内容刚出现几秒就被拉回一小时前的样子
 * （录屏 17:30 → 17:00）。
 *
 * 边界两条，都是为了不把脏数据当成新增捞回来：
 *   1. 必须是**连续尾部** —— 中间任一条能对上就停，历史错位不会被整段保留；
 *   2. 遇到「定时任务已发起」这类 pending 标记条目也停 —— 那类条目的插回位置
 *      有专门的口径（见 mergePendingScheduledTaskRunEntries，要插在最后一条
 *      assistant 之前），这里不管，免得把它挤到回复后面去。
 */
export const collectLocalOnlyTailEntries = (
  authoritative: ReadonlyArray<ReconciledConversationEntry>,
  local: ReadonlyArray<ReconciledConversationEntry>,
): ReconciledConversationEntry[] => {
  const present = new Set(authoritative.map((entry) => `${entry.role}\x1f${entry.text}`));
  const tail: ReconciledConversationEntry[] = [];
  for (let idx = local.length - 1; idx >= 0; idx -= 1) {
    const entry = local[idx];
    if (isPendingScheduledTaskRunEntry(entry)) break;
    if (present.has(`${entry.role}\x1f${entry.text}`)) break;
    tail.unshift(entry);
  }
  return tail;
};

/**
 * 本地独有的「定时任务 run 产出」条目 —— **任意位置**，不限于尾部。
 *
 * 背景（2026-11-19 歌曲分享会话 2bd592a8 现场，诊断包「微信 主对话框.zip」）：
 * cron 隔离 run 的产出由 CronRunHistorySync 写进目标 IM 会话，条目带
 * `openclawCronRunSessionKey`。**微信投递失败时（对方 48h 未说话、上下文过期），
 * 引擎的 IM transcript 里没有这一轮** —— delivery mirror 只带成功投递的结果。
 * 于是本地有、权威没有，`chat.history` 对账拿权威整窗覆盖本地。
 *
 * collectLocalOnlyTailEntries 只保护**尾部连续**的独有条：失败轮后面若已有
 * 成功轮落在尾部（权威能对上），扫描第一步就 break，夹在中间的失败轮正文
 * 在 full replace 里被整段抹掉 —— 用户看到的就是「任务执行成功、运行历史
 * 有内容、对话框里却什么都没有」。
 *
 * 判据必须认 cron run 标记：不带标记的本地独有条（半截 streaming 条、僵尸
 * 条等）不在这里保护，仍走原有尾部口径，避免养出「对齐点恒 -1、每 10 秒
 * 一次 full replace」的历史抖动风暴（见 isInSyncToleratingCronWakeAndLocalTail
 * 的注释）。
 */
export const collectLocalOnlyCronRunEntries = (
  authoritative: ReadonlyArray<ReconciledConversationEntry>,
  local: ReadonlyArray<ReconciledConversationEntry>,
): ReconciledConversationEntry[] => {
  const present = new Set(authoritative.map((entry) => historyEntryKey(entry)));
  const collected: ReconciledConversationEntry[] = [];
  const seen = new Set<string>();
  for (const entry of local) {
    if (isPendingScheduledTaskRunEntry(entry)) continue;
    if (readCronRunMetadataKey(entry.metadata) == null) continue;
    const key = historyEntryKey(entry);
    if (present.has(key) || seen.has(key)) continue;
    seen.add(key);
    collected.push(entry);
  }
  return collected;
};

/**
 * 把本地独有的 cron 轮条目按 timestamp 插回替换结果。
 *
 * 不重新整体排序：替换结果里的权威顺序必须原样保留，只把「权威里没有、
 * 本地 cron 轮产出」的条目插到它按落库时间应在的位置。无时间戳的权威条
 * （引擎新回灌、本地尚未见过）一律视为「比所有已知时间新」，插回条不会
 * 越过它们。
 */
export const mergeLocalOnlyCronRunEntries = (
  entries: ReconciledConversationEntry[],
  localEntries: ReadonlyArray<ReconciledConversationEntry>,
  authoritative: ReadonlyArray<ReconciledConversationEntry>,
): ReconciledConversationEntry[] => {
  const extras = collectLocalOnlyCronRunEntries(authoritative, localEntries);
  if (extras.length === 0) return entries;

  const existingKeys = new Set(entries.map((entry) => historyEntryKey(entry)));
  const pending = extras.filter((entry) => !existingKeys.has(historyEntryKey(entry)));
  if (pending.length === 0) return entries;

  // 先把本地同内容消息的时间戳回填到替换结果上，才能按下标时间插入。
  // （权威条目常常不带 timestamp，replaceConversationMessages 前的那次回填
  // 发生在调用方，这里必须自己先做一次，否则插回点会退化成尾部。）
  const result = applyLocalTimestampsToEntries([...entries], localEntries);
  for (const extra of pending) {
    let insertAt = result.length;
    if (isValidMessageTimestamp(extra.timestamp)) {
      const idx = result.findIndex(
        (entry) => isValidMessageTimestamp(entry.timestamp) && entry.timestamp > extra.timestamp!,
      );
      if (idx >= 0) insertAt = idx;
    }
    result.splice(insertAt, 0, extra);
  }
  return result;
};

/**
 * Find the tail-alignment point between local and authoritative entries.
 *
 * `chat.history` can return a bounded tail window that starts in the middle of
 * a turn, often with an assistant entry before the first user anchor. Prefer a
 * full role/text overlap first; then fall back to user-message anchors and
 * report both the local and authoritative start indices so leading orphan
 * assistant entries are not duplicated into the local prefix on every poll.
 */
export const findTailAlignment = (
  localEntries: ReadonlyArray<{ role: 'user' | 'assistant'; text: string; metadata?: Record<string, unknown> }>,
  authEntries: ReadonlyArray<{ role: 'user' | 'assistant'; text: string; metadata?: Record<string, unknown> }>,
): { localIdx: number; authIdx: number } | null => {
  if (authEntries.length === 0) return null;
  if (localEntries.length === 0) return { localIdx: 0, authIdx: 0 };

  // 这条会话的「同一条消息」判据必须认 cron 包装等价，否则带定时任务消息的
  // channel 会话永远对不上（每次都对到 -1 → full replace → 界面重载抖动，
  // 见 isSameHistoryEntryWithCronWrapper）。
  const maxEntryOverlap = Math.min(localEntries.length, authEntries.length);
  for (let overlap = maxEntryOverlap; overlap >= 1; overlap -= 1) {
    const localStart = localEntries.length - overlap;
    let match = true;
    for (let idx = 0; idx < overlap; idx += 1) {
      if (!isSameHistoryEntryWithCronWrapper(localEntries[localStart + idx], authEntries[idx])) {
        match = false;
        break;
      }
    }
    if (match) {
      return { localIdx: localStart, authIdx: 0 };
    }
  }

  const localUsers: Array<{ idx: number; entry: { role: 'user' | 'assistant'; text: string; metadata?: Record<string, unknown> } }> = [];
  for (let i = 0; i < localEntries.length; i++) {
    if (localEntries[i].role === 'user') {
      localUsers.push({ idx: i, entry: localEntries[i] });
    }
  }

  const authUsers: Array<{ idx: number; entry: { role: 'user' | 'assistant'; text: string; metadata?: Record<string, unknown> } }> = [];
  for (let i = 0; i < authEntries.length; i++) {
    const entry = authEntries[i];
    if (entry.role === 'user') {
      authUsers.push({ idx: i, entry });
    }
  }

  if (authUsers.length === 0 || localUsers.length === 0) {
    return { localIdx: 0, authIdx: 0 };
  }

  const maxK = Math.min(localUsers.length, authUsers.length);
  for (let k = maxK; k >= 1; k--) {
    const localStart = localUsers.length - k;
    let match = true;
    for (let j = 0; j < k; j++) {
      if (!isSameHistoryEntryWithCronWrapper(localUsers[localStart + j].entry, authUsers[j].entry)) {
        match = false;
        break;
      }
    }
    if (match) {
      const localIdx = localUsers[localStart].idx;
      const authIdx = authUsers[0].idx;
      if (authIdx > 0) {
        const leadingLocalIdx = localIdx - authIdx;
        const leadingAuthAlreadyPresent = leadingLocalIdx >= 0
          && authEntries.slice(0, authIdx).every((entry, idx) =>
            isSameHistoryEntryWithCronWrapper(localEntries[leadingLocalIdx + idx], entry),
          );
        if (!leadingAuthAlreadyPresent) {
          return {
            localIdx: Math.max(0, leadingLocalIdx),
            authIdx: 0,
          };
        }
      }
      return {
        localIdx,
        authIdx,
      };
    }
  }

  return null;
};
