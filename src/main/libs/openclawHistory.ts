import {
  isEngineSystemTurnText,
  isInternalSessionBoundarySystemText,
} from '../../common/coworkSystemMessages';
import { isOpenClawBookkeepingModel } from '../../common/openclawModelMarkers';
import {
  parseScheduledReminderPrompt,
  parseSimpleScheduledReminderText,
} from '../../scheduledTask/reminderText';
import { parseAssistantInlineThinking, stripAssistantInlineThinking } from './assistantVisibleText';
import { stripToolCallXmlFromAssistantText } from './openclawAssistantText';

type GatewayHistoryRole = 'user' | 'assistant' | 'system';

export interface GatewayHistoryEntry {
  role: GatewayHistoryRole;
  text: string;
  timestamp?: number;
  usage?: { input?: number; output?: number; cacheRead?: number; totalTokens?: number };
  model?: string;
  /**
   * 这条 assistant 行的 `model` 字段是引擎的**记账标记**（`delivery-mirror` /
   * `gateway-injected`），不是模型名 —— 入口已经把它拦成空（`model` 缺席）。
   *
   * 下游需要这个事实才能安全兜底：IM 投递镜像行（`message` 工具把结果发到钉钉）
   * 在引擎侧就是这种形状，而它确实带 usage。若只看到「有 usage 无 model」，
   * 无法区分「引擎没给模型」与「模型被我们拦掉了」—— 前者该保持空白，
   * 后者该去同 run 邻居那里借模型（详见 openclawRuntimeAdapter 的
   * `lastAssistantModel` 兜底）。判据必须具名，见
   * src/common/openclawModelMarkers.ts 的文件头。
   */
  modelIsBookkeeping?: true;
  mediaAttachments?: GatewayHistoryMediaAttachment[];
}

export interface GatewayHistoryMediaAttachment {
  localPath: string;
  mimeType?: string;
}

const HEARTBEAT_ACK_RE = /^[`*_~"'“”‘’()[\]{}<>.,!?;:，。！？；：\s-]{0,8}HEARTBEAT_OK[`*_~"'“”‘’()[\]{}<>.,!?;:，。！？；：\s-]{0,8}$/i;
const SILENT_REPLY_RE = /^[`*_~"'“”‘’()[\]{}<>.,!?;:，。！？；：\s-]{0,8}NO_REPLY[`*_~"'“”‘’()[\]{}<>.,!?;:，。！？；：\s-]{0,8}$/i;
const SILENT_REPLY_TOKEN = 'NO_REPLY';
const HEARTBEAT_PROMPT_MARKERS = [
  'read heartbeat.md if it exists',
  'when reading heartbeat.md',
  'reply heartbeat_ok',
  'do not infer or repeat old tasks from prior chats',
] as const;
const PRE_COMPACTION_MEMORY_FLUSH_MARKERS = [
  'pre-compaction memory flush',
  'store durable memories only in memory/',
  'reply with no_reply',
] as const;

/**
 * 引擎 chat.history 的两条「降级哨兵」。命中说明这条消息的**正文已经不在响应里**，
 * 返回的只是引擎自己写的占位字符串 —— 它不是模型说的话，任何链路都不得当正文用。
 *
 * 来源 `openclaw/src/gateway/server-methods/chat-history-budget.ts`：
 * - `CHAT_HISTORY_OVERSIZED_PLACEHOLDER`：单条消息 UTF-8 > 128KB
 *   （`CHAT_HISTORY_MAX_SINGLE_MESSAGE_BYTES`）时整条替换。
 * - `CHAT_HISTORY_UNAVAILABLE_SENTINEL`：连占位符都塞不下时的兜底。
 *
 * 为什么必须在取字口挡掉（2026-11-07 比赛助手会话实测）：kimi-k3 一轮吐出 182632
 * 字符正文（280KB），引擎在 chat.history 里换成 41 字符占位符；
 * `syncFinalAssistantWithHistory` 照旧把这条 history 当权威正文，于是
 * `[Debug:syncFinal] updating last segment: 182632 -> 41` —— 已正确落库的完整正文
 * 被永久改写成占位字符串。调 maxChars 挡不住，因为这是字节闸不是字符闸。
 * 挡掉之后该轮取到的正文为空，syncFinal 提前 return，**保住已落库的原文**。
 */
const CHAT_HISTORY_DEGRADED_SENTINELS = [
  '[chat.history omitted: message too large]',
  '[chat.history unavailable: transcript too large to display; the full history is preserved on disk]',
] as const;

export const isChatHistoryDegradedSentinel = (text: string): boolean => {
  const trimmed = text.trim();
  return CHAT_HISTORY_DEGRADED_SENTINELS.some((sentinel) => trimmed === sentinel);
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
};

const collectTextChunks = (value: unknown): string[] => {
  if (typeof value === 'string') {
    const text = stripAssistantInlineThinking(value);
    return text ? [text] : [];
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => collectTextChunks(item));
  }

  if (!isRecord(value)) {
    return [];
  }

  const chunks: string[] = [];
  if (typeof value.text === 'string') {
    const text = stripAssistantInlineThinking(value.text);
    if (text) {
      chunks.push(text);
    }
  }
  // Skip thinking blocks from regular text extraction (handled separately)
  // if (value.type === 'thinking') → see collectThinkingChunks()

  if (value.content !== undefined) {
    chunks.push(...collectTextChunks(value.content));
  }
  if (value.parts !== undefined) {
    chunks.push(...collectTextChunks(value.parts));
  }

  return chunks;
};

const parseGatewayTimestamp = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) {
    return numeric;
  }

  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const extractGatewayTimestamp = (message: Record<string, unknown>): number | undefined => {
  return parseGatewayTimestamp(message.timestamp)
    ?? parseGatewayTimestamp(message.createdAt)
    ?? parseGatewayTimestamp(message.created_at)
    ?? parseGatewayTimestamp(message.time);
};

const getStringArrayField = (message: Record<string, unknown>, keys: string[]): string[] => {
  for (const key of keys) {
    const value = message[key];
    if (typeof value === 'string' && value.trim()) {
      return [value.trim()];
    }
    if (Array.isArray(value)) {
      return value
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean);
    }
  }
  return [];
};

const extractGatewayMediaAttachments = (message: Record<string, unknown>): GatewayHistoryMediaAttachment[] | undefined => {
  const paths = getStringArrayField(message, ['MediaPaths', 'mediaPaths', 'MediaPath', 'mediaPath']);
  if (paths.length === 0) {
    return undefined;
  }

  const mimeTypes = getStringArrayField(message, ['MediaTypes', 'mediaTypes', 'MediaType', 'mediaType']);
  const seen = new Set<string>();
  const attachments: GatewayHistoryMediaAttachment[] = [];
  for (let index = 0; index < paths.length; index += 1) {
    const localPath = paths[index];
    const key = localPath.replace(/\\/g, '/').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const mimeType = mimeTypes[index] || mimeTypes[0];
    attachments.push({
      localPath,
      ...(mimeType ? { mimeType } : {}),
    });
  }

  return attachments.length > 0 ? attachments : undefined;
};

const extractGatewayMessageTextRaw = (message: unknown): string => {
  if (typeof message === 'string') {
    return message;
  }
  if (!isRecord(message)) {
    return '';
  }

  const content = message.content;
  if (typeof content === 'string') {
    return stripAssistantInlineThinking(content);
  }
  if (Array.isArray(content)) {
    const chunks = collectTextChunks(content);
    if (chunks.length > 0) {
      return chunks.join('\n');
    }
  }
  if (isRecord(content)) {
    const chunks = collectTextChunks(content);
    if (chunks.length > 0) {
      return chunks.join('\n');
    }
  }
  if (typeof message.text === 'string') {
    return stripAssistantInlineThinking(message.text);
  }
  return '';
};

/**
 * 网关消息 → 可见正文。**所有 chat.history 回灌链的公共取字口**：
 * 定时任务（syncCronRunHistory）、子代理（historyBackfill / childHistorySync /
 * subagentTracker）、渠道会话对账（reconcileWithHistory）、以及聊天落库兜底
 * （syncFinalAssistantWithHistory）全都从这里取正文。
 *
 * 引擎侧 chat.history 的显示投影（gateway/chat-display-projection.sanitize.ts）
 * **只做截断**，不做 assistant 可见文本投影 —— 它不剥模型「把工具调用写成正文 XML」
 * 留下的 `<invoke …></invoke></minimax:tool_call>`。客户端原先默认 history 是干净的，
 * 于是定时任务把残渣原样落库、一路漏到界面（2026-10-13 客户机复现；正文四条来路
 * 已在 resolveAssistantSegmentText 收口、thinking 侧另有 sanitizeThinkingText）。
 *
 * 收在这里最彻底：下游不必各自记得剥。剥完的第一批同步还会把**已经落库的脏行**
 * 按权威文本覆写回去，历史遗留残渣随下一次 cron 对账自愈。
 *
 * 降级哨兵（见 CHAT_HISTORY_DEGRADED_SENTINELS）同样收在这一层：引擎用占位符
 * 顶掉的正文对**所有**回灌链都无效，任何一个下游拿它当正文都会把真内容盖掉。
 */
export const extractGatewayMessageText = (message: unknown): string => {
  const text = stripToolCallXmlFromAssistantText(extractGatewayMessageTextRaw(message));
  return isChatHistoryDegradedSentinel(text) ? '' : text;
};

/**
 * 这条网关消息是不是被引擎降级成了占位符（只看原始正文，不看剥离后结果）。
 *
 * 为什么光靠 extractGatewayMessageText 返回空串还不够：`extractLastAssistantSegmentInTurn`
 * 是「取最后一条 assistant」语义，把占位符读成空串之后它会**顺着 loop 退回更早的段**，
 * 拿中间某个工具轮的话去覆盖最后一条已落库的正确正文。命中降级时整轮就该放弃，
 * 不能退而求其次。判定必须看原始正文，否则剥离逻辑一旦改动就判不准。
 */
export const isGatewayMessageDegraded = (message: unknown): boolean => {
  if (typeof message === 'string') {
    return isChatHistoryDegradedSentinel(message);
  }
  if (!isRecord(message)) {
    return false;
  }
  return isChatHistoryDegradedSentinel(extractGatewayMessageTextRaw(message));
};

const collectThinkingChunks = (value: unknown): string[] => {
  if (typeof value === 'string') {
    const thinking = parseAssistantInlineThinking(value).thinkingText;
    return thinking ? [thinking] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectThinkingChunks(item));
  }
  if (!isRecord(value)) return [];

  const chunks: string[] = [];
  if (typeof value.text === 'string') {
    const thinking = parseAssistantInlineThinking(value.text).thinkingText;
    if (thinking) {
      chunks.push(thinking);
    }
  }
  if (value.type === 'thinking' && typeof value.thinking === 'string') {
    const thinking = value.thinking.trim();
    if (thinking) {
      chunks.push(thinking);
    }
  }
  for (const key of ['reasoning_content', 'reasoning', 'reasoning_text'] as const) {
    if (typeof value[key] === 'string') {
      const thinking = value[key].trim();
      if (thinking) {
        chunks.push(thinking);
      }
    }
  }
  if (value.content !== undefined) {
    chunks.push(...collectThinkingChunks(value.content));
  }
  if (value.parts !== undefined) {
    chunks.push(...collectThinkingChunks(value.parts));
  }
  return chunks;
};

export const extractGatewayMessageThinking = (message: unknown): string => {
  if (!isRecord(message)) return '';
  return collectThinkingChunks(message).join('\n\n').trim();
};

export const buildScheduledReminderSystemMessage = (text: string): string | null => {
  const parsed = parseScheduledReminderPrompt(text);
  if (!parsed) {
    return parseSimpleScheduledReminderText(text)?.reminderText ?? null;
  }

  return parsed.reminderText;
};

export const isHeartbeatAckText = (text: string): boolean => HEARTBEAT_ACK_RE.test(text.trim());

export const isSilentReplyText = (text: string): boolean => SILENT_REPLY_RE.test(text.trim());

export const isSilentReplyPrefixText = (text: string): boolean => {
  const trimmed = text.trimStart();
  if (!trimmed || trimmed.length < 2) return false;
  if (isSilentReplyText(trimmed)) return false;
  if (trimmed !== trimmed.toUpperCase()) return false;
  if (/[^A-Z_]/.test(trimmed)) return false;
  const tokenUpper = SILENT_REPLY_TOKEN.toUpperCase();
  if (!tokenUpper.startsWith(trimmed)) return false;
  if (trimmed.includes('_')) return true;
  return trimmed === 'NO';
};

const TRAILING_SILENT_REPLY_RE = /\n\s*NO_REPLY\s*$/i;

export const stripTrailingSilentReplyToken = (text: string): string => {
  return text.replace(TRAILING_SILENT_REPLY_RE, '').trimEnd();
};

const TRAILING_SILENT_REPLY_PARTIAL_TOKENS = [
  'NO_REPLY', 'NO_REPL', 'NO_REP', 'NO_RE', 'NO_R', 'NO_', 'NO',
];

export const stripTrailingSilentReplyTail = (text: string): string => {
  const stripped = text.replace(TRAILING_SILENT_REPLY_RE, '');
  if (stripped !== text) return stripped.trimEnd();
  const lastNewline = text.lastIndexOf('\n');
  if (lastNewline < 0) return text;
  const tail = text.slice(lastNewline + 1).trim().toUpperCase();
  if (!tail) return text;
  for (const token of TRAILING_SILENT_REPLY_PARTIAL_TOKENS) {
    if (tail === token) {
      return text.slice(0, lastNewline).trimEnd();
    }
  }
  return text;
};

export const isHeartbeatPromptText = (text: string): boolean => {
  const normalized = text.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return HEARTBEAT_PROMPT_MARKERS.every((marker) => normalized.includes(marker));
};

export const isPreCompactionMemoryFlushPromptText = (text: string): boolean => {
  const normalized = text.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return PRE_COMPACTION_MEMORY_FLUSH_MARKERS.every((marker) => normalized.includes(marker));
};

export const shouldSuppressHeartbeatText = (role: GatewayHistoryRole, text: string): boolean => {
  if ((role === 'assistant' || role === 'system') && (isHeartbeatAckText(text) || isSilentReplyText(text))) {
    return true;
  }
  if (role === 'user' && (isHeartbeatPromptText(text) || isPreCompactionMemoryFlushPromptText(text))) {
    return true;
  }
  return false;
};

export const extractGatewayHistoryEntry = (message: unknown): GatewayHistoryEntry | null => {
  if (!isRecord(message)) {
    return null;
  }

  const role = typeof message.role === 'string' ? message.role.trim().toLowerCase() : '';
  if (role !== 'user' && role !== 'assistant' && role !== 'system') {
    return null;
  }

  let text = extractGatewayMessageText(message).trim();
  const mediaAttachments = extractGatewayMediaAttachments(message);
  if (!text && !(role === 'user' && mediaAttachments?.length)) {
    return null;
  }
  if (role === 'assistant') {
    text = stripTrailingSilentReplyToken(text);
    if (!text) {
      return null;
    }
  }
  if (shouldSuppressHeartbeatText(role, text)) {
    return null;
  }
  if (role === 'system' && isInternalSessionBoundarySystemText(text)) {
    return null;
  }
  // 引擎的内部 system turn（重启恢复 / 滞留回复重试 / 子代理续跑）下发时 role 是 `user`
  // 而不是 `system`，上面那条 system 闸拦不到它。放过的后果（2026-09-29 实机）：它被当成
  // 用户消息渲染进对话流，同时让 main session 的 history 显得「有内容」→ 每次启动都新建
  // 一个 [OpenClaw] 本地会话。这里是所有历史回灌的公共入口，拦这里最彻底。
  if (isEngineSystemTurnText(text)) {
    return null;
  }

  const reminderSystemMessage = role === 'user'
    ? buildScheduledReminderSystemMessage(text)
    : null;
  const timestamp = extractGatewayTimestamp(message);
  if (reminderSystemMessage) {
    return {
      role: 'system',
      text: reminderSystemMessage,
      ...(timestamp != null && { timestamp }),
    };
  }

  // Extract usage and model for assistant messages
  let usage: { input?: number; output?: number; cacheRead?: number; totalTokens?: number } | undefined;
  let model: string | undefined;
  let modelIsBookkeeping: true | undefined;
  if (role === 'assistant') {
    if (isRecord(message.usage)) {
      const u = message.usage as Record<string, unknown>;
      const input = typeof u.input === 'number' ? u.input
        : typeof u.inputTokens === 'number' ? u.inputTokens : undefined;
      const output = typeof u.output === 'number' ? u.output
        : typeof u.outputTokens === 'number' ? u.outputTokens : undefined;
      const cacheRead = typeof u.cacheRead === 'number' ? u.cacheRead
        : typeof u.cacheReadTokens === 'number' ? u.cacheReadTokens : undefined;
      const totalTokens = typeof u.totalTokens === 'number' ? u.totalTokens : undefined;
      if (input != null || output != null || cacheRead != null || totalTokens != null) {
        usage = {
          ...(input != null && { input }),
          ...(output != null && { output }),
          ...(cacheRead != null && { cacheRead }),
          ...(totalTokens != null && { totalTokens }),
        };
      }
    }
    // 引擎的**记账行**（`delivery-mirror` / `gateway-injected`）没有真实模型，它那个
    // model 字段是标记不是模型名。这里不拦住的话，伪名会一路走到 metadata.model，
    // 最后被 AssistantMessageMeta 当成模型名显示在消息底下（2026-09-28 用户实机看到的
    // 字面量「delivery-mirror」）。这里是所有历史回灌的公共入口，拦这里最彻底。
    // 定义、为什么展示层也要拦一道、为什么判据必须具名而不能按形状猜：
    // 见 src/common/openclawModelMarkers.ts 的文件头。
    if (typeof message.model === 'string' && message.model.trim()) {
      if (isOpenClawBookkeepingModel(message.model)) {
        // 记账行：模型名是标记不是名字。拦掉伪名，同时**留下这个事实**
        //（见 modelIsBookkeeping 的注释：下游要靠它区分「引擎没给」和
        //「被我们拦掉了」）。
        modelIsBookkeeping = true;
      } else {
        model = message.model;
      }
    }
  }

  return {
    role,
    text,
    ...(timestamp != null && { timestamp }),
    ...(usage && { usage }),
    ...(model && { model }),
    ...(modelIsBookkeeping && { modelIsBookkeeping }),
    ...(mediaAttachments && { mediaAttachments }),
  };
};

export const extractGatewayHistoryEntries = (messages: unknown[]): GatewayHistoryEntry[] => {
  return messages
    .map((message) => extractGatewayHistoryEntry(message))
    .filter((entry): entry is GatewayHistoryEntry => entry !== null);
};
