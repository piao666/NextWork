import Database from 'better-sqlite3';
import crypto from 'crypto';
import { app } from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';

import { CoworkSystemMessageKind } from '../common/coworkSystemMessages';
import { CoworkErrorI18nKey } from '../common/coworkErrorClassify';
// 引擎的记账标记判据（`delivery-mirror` / `gateway-injected` 不是模型名）。
// 本文件只用它来**识别并跳过**这类值，不产生任何新语义。定义与判据见该文件头。
import { isOpenClawBookkeepingModel } from '../common/openclawModelMarkers';
import { AgentId, normalizeAgentAvatarIcon } from '../shared/agent';
import {
  COWORK_MESSAGE_PAGE_SIZE,
  COWORK_SESSION_PAGE_SIZE,
  CoworkForkMode,
  type CoworkForkMode as CoworkForkModeType,
} from '../shared/cowork/constants';
import type { CoworkErrorDetail } from '../shared/cowork/errorDetail';
import {
  type CoworkGoal,
  normalizeCoworkGoal,
} from '../shared/cowork/goal';
// 「这一条消息属于哪一轮定时任务 run」。同一个 run 的全部 assistant 消息共用同一个值，
// 权威 entry 由 openclawCronRunHistorySync.withCronRunHistoryMetadata 打上、本地行由
// app 落库时打上 —— 两侧同源同名（见 shared/cowork/openclawCronSessionKey.ts）。
import { OpenClawCronRunMetadataKey } from '../shared/cowork/openclawCronSessionKey';
import {
  COWORK_RAIL_TOOLTIP_PREVIEW_MAX_LENGTH,
  type CoworkMessageRailIndexItem,
  getCoworkRailPreview,
} from '../shared/cowork/rail';
import {
  type CoworkSelectedTextSnippet,
  CoworkSelectedTextSource,
} from '../shared/cowork/selectedText';
// 续接会话的标题生成：「（续）」会累积成「（续）（续）」，改为编号（续1）/(续2)。
// 判据与理由见该文件头。
import { buildContinuationSessionTitle } from '../shared/cowork/sessionContinuationTitle';
import type {
  KitReference,
  ResolvedKitCapabilities,
} from '../shared/kit/constants';
import {
  type Platform,
  PlatformRegistry,
} from '../shared/platform';
import { LOCAL_ACCOUNT_OWNER_KEY } from './accountOwner';
import { reconcileAgentUsage } from './agentUsage';
import { stringifyCoworkMetadataForStorage } from './coworkMetadataPayload';
import { t } from './i18n';
import {
  ContinuityCapsuleSource,
  type CoworkContinuityCapsule,
} from './libs/agentEngine/coworkContinuityCapsule';
import {
  type SessionProjection,
  type SessionProjectionChanges,
  SessionProjectionNotifications,
} from './libs/sessionProjectionNotifications';
import { sanitizeUserVisibleBrandText } from './libs/userVisibleBranding';


/**
 * 面向用户的会话列表只显示「顶层会话」，不显示被物化的子 agent 会话。
 *
 * 来由（2026-10-19 用户报障）：主 agent 派发的子 agent 会以平级会话的身份出现在
 * 左侧对话任务列表里。根因是 `upsertSubagentChildSession` 把它物化成了一条真实的
 * `cowork_sessions` 行，而列表查询只按 agent_id 过滤、不看 parent_session_id。
 * 子 agent 本来就该只在主会话的右侧「子智能体」面板里看（见
 * specs/features/subagent-artifact-panel 的 FR-6）。
 *
 * 判据为什么带 fork_mode：`parent_session_id` 这一列身兼三义，只有第一种要排除 ——
 *   1. 物化的子 agent 会话：parent 非空 + fork_mode='none'（INSERT/UPDATE 都没写该列，
 *      走 schema 的 `TEXT NOT NULL DEFAULT 'none'`）→ **排除**；
 *   2. fork 出来的会话：parent 非空 + fork_mode ∈ {conversation,worktree,capsule-only}
 *      （forkSession 写入）→ 保留，那是用户主动建的；
 *   3. 定时任务接任会话：rebindScheduledTaskSession 会把 parent 提升回 NULL → 保留。
 * 已穷举 src/main 下对 parent_session_id 的写入，只有 upsertSubagentChildSession 能
 * 产出第 1 种行。
 *
 * 残余风险（可接受，勿轻易改判据）：a) forkSession 若被传入 forkMode:'none' 会误伤，
 * 当前生产路径只传 conversation/capsule-only；b) 老库中 parent_session_id 与 fork_mode
 * 两列的引入先后无法从压平的历史判定（本仓对话数据不迁移，风险低）。
 *
 * 刻意**不**用 `NOT EXISTS (SELECT 1 FROM subagent_runs …)` 作判据：父会话被删时
 * tracker 会先删 subagent_runs，孤儿物化子行会因此重新漏回列表。
 *
 * 该谓词只约束展示口径，不删数据：右侧子智能体面板、子会话续聊、删子 agent 等链路
 * 仍依赖这些行。将来若复活 recentChats / conversationSearch（当前零调用者），需一并加。
 */
const VISIBLE_SESSION_PREDICATE =
  "(s.parent_session_id IS NULL OR COALESCE(s.fork_mode, 'none') <> 'none')";

const DEFAULT_PROJECT_DIR_CANDIDATES = [
  path.join(os.homedir(), 'KoniKoni', 'project'), path.join(os.homedir(), 'NextWork', 'project'),
  path.join(os.homedir(), 'nextwork', 'project'),
  path.join(os.homedir(), 'NextClaw', 'project'),
  path.join(os.homedir(), 'nextclaw', 'project'),
  path.join(os.homedir(), 'lobsterai', 'project'),
];

// Default working directory for new users
const getDefaultWorkingDirectory = (): string => {
  return DEFAULT_PROJECT_DIR_CANDIDATES[0];
};

const TASK_WORKSPACE_CONTAINER_DIR = '.lobsterai-tasks';

const normalizeRecentWorkspacePath = (cwd: string): string => {
  const resolved = path.resolve(cwd);
  const marker = `${path.sep}${TASK_WORKSPACE_CONTAINER_DIR}${path.sep}`;
  const markerIndex = resolved.lastIndexOf(marker);
  if (markerIndex > 0) {
    return resolved.slice(0, markerIndex);
  }
  return resolved;
};

const DEFAULT_MEMORY_ENABLED = true;
const DEFAULT_MEMORY_IMPLICIT_UPDATE_ENABLED = true;
const DEFAULT_MEMORY_LLM_JUDGE_ENABLED = false;
export type CoworkMemoryGuardLevel = 'strict' | 'standard' | 'relaxed';
const DEFAULT_MEMORY_GUARD_LEVEL: CoworkMemoryGuardLevel = 'strict';
const DEFAULT_MEMORY_USER_MEMORIES_MAX_ITEMS = 12;
const MIN_MEMORY_USER_MEMORIES_MAX_ITEMS = 1;
const MAX_MEMORY_USER_MEMORIES_MAX_ITEMS = 60;
const MEMORY_NEAR_DUPLICATE_MIN_SCORE = 0.82;
const MEMORY_PROCEDURAL_TEXT_RE =
  /(执行以下命令|run\s+(?:the\s+)?following\s+command|\b(?:cd|npm|pnpm|yarn|node|python|bash|sh|git|curl|wget)\b|\$[A-Z_][A-Z0-9_]*|&&|--[a-z0-9-]+|\/tmp\/|\.sh\b|\.bat\b|\.ps1\b)/i;
const MEMORY_ASSISTANT_STYLE_TEXT_RE = /^(?:使用|use)\s+[A-Za-z0-9._-]+\s*(?:技能|skill)/i;

const DEFAULT_EMBEDDING_ENABLED = false;
const DEFAULT_EMBEDDING_PROVIDER = 'openai';
const DEFAULT_EMBEDDING_MODEL = '';
const DEFAULT_EMBEDDING_LOCAL_MODEL_PATH = '';
const DEFAULT_EMBEDDING_VECTOR_WEIGHT = 0.7;
const DEFAULT_EMBEDDING_REMOTE_BASE_URL = '';
const DEFAULT_EMBEDDING_REMOTE_API_KEY = '';

const DEFAULT_DREAMING_ENABLED = false;
const DEFAULT_DREAMING_FREQUENCY = '0 3 * * *';
const DEFAULT_DREAMING_MODEL = '';
const DEFAULT_DREAMING_TIMEZONE = '';

// 技能自进化「自主进化」默认开，理由见 CoworkConfig.skillWorkshopAutonomousEnabled 的注释。
const DEFAULT_SKILL_WORKSHOP_AUTONOMOUS_ENABLED = true;
// 技能自进化「进化周期」默认 1 天（界面顶栏那个「1天 ⌄」）。**默认必须 ≥1**：
// 引擎侧 historyScanIntervalDays 的 0 是「不扫」，默认落 0 等于整个自主进化空转
// （2026-10-26 测试反馈「开了也检测不到技能」的根因之一）。
const DEFAULT_SKILL_WORKSHOP_SCAN_INTERVAL_DAYS = 1;
/** 引擎 side schema 的边界：0-30 的整数（见 openclaw zod-schema.root-shape.ts）。 */
const MAX_SKILL_WORKSHOP_SCAN_INTERVAL_DAYS = 30;

/**
 * 「一轮被应用打断、没出结果」时本轮最后一条有效消息的形状：
 *  - tool_use：进程死在工具还在跑的时候；
 *  - 已收尾的 thinking：模型卡在「想好了要干什么」与「真的去干」之间。
 * 见 CoworkStore.markInterruptedTurns。
 */
function isInterruptedShape(message: CoworkMessage): boolean {
  if (message.type === 'tool_use') return true;
  return message.type === 'assistant'
    && message.metadata?.isThinking === true
    && message.metadata?.isFinal === true;
}

/**
 * 旧版 resetRunningSessions 落的**中性灰字**：只带 `kind: InterruptedTurn`，没有
 * error / errorKey。渲染层没有任何分支认它，所以它在界面上永远只是一行灰字。
 * 一旦被 markInterruptedTurns 升级过（带上 errorKey），就不再是这个形状。
 */
function isLegacyInterruptedNotice(message: CoworkMessage): boolean {
  if (message.type !== 'system') return false;
  const metadata = message.metadata;
  if (metadata?.kind !== CoworkSystemMessageKind.InterruptedTurn) return false;
  if (metadata.isError === true) return false;
  if (typeof metadata.error === 'string' && metadata.error.trim() !== '') return false;
  if (typeof metadata.errorKey === 'string' && metadata.errorKey.trim() !== '') return false;
  return true;
}

// Regexes and helper inlined from the removed coworkMemoryExtractor module.
// Used only by shouldAutoDeleteMemoryText() during startup memory cleanup.
const CHINESE_QUESTION_PREFIX_RE = /^(?:请问|问下|问一下|是否|能否|可否|为什么|为何|怎么|如何|谁|什么|哪(?:里|儿|个)?|几|多少|要不要|会不会|是不是|能不能|可不可以|行不行|对不对|好不好)/u;
const ENGLISH_QUESTION_PREFIX_RE = /^(?:what|who|why|how|when|where|which|is|are|am|do|does|did|can|could|would|will|should)\b/i;
const QUESTION_INLINE_RE = /(是不是|能不能|可不可以|要不要|会不会|有没有|对不对|好不好)/i;
const QUESTION_SUFFIX_RE = /(吗|么|呢|嘛)\s*$/u;

function isQuestionLikeMemoryText(text: string): boolean {
  // This function has its own normalization (strips trailing punctuation)
  // that differs from normalizeMemoryText, so it cannot reuse that helper.
  const normalized = text.replace(/\s+/g, ' ').trim().replace(/[。！!]+$/g, '').trim();
  if (!normalized) return false;
  if (/[？?]\s*$/.test(normalized)) return true;
  if (CHINESE_QUESTION_PREFIX_RE.test(normalized)) return true;
  if (ENGLISH_QUESTION_PREFIX_RE.test(normalized)) return true;
  if (QUESTION_INLINE_RE.test(normalized)) return true;
  if (QUESTION_SUFFIX_RE.test(normalized)) return true;
  return false;
}

function normalizeMemoryGuardLevel(value: string | undefined): CoworkMemoryGuardLevel {
  if (value === 'strict' || value === 'standard' || value === 'relaxed') return value;
  return DEFAULT_MEMORY_GUARD_LEVEL;
}

function parseBooleanConfig(value: string | undefined, fallback: boolean): boolean {
  if (!value) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on')
    return true;
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off')
    return false;
  return fallback;
}

function clampMemoryUserMemoriesMaxItems(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MEMORY_USER_MEMORIES_MAX_ITEMS;
  return Math.max(
    MIN_MEMORY_USER_MEMORIES_MAX_ITEMS,
    Math.min(MAX_MEMORY_USER_MEMORIES_MAX_ITEMS, Math.floor(value)),
  );
}

function parseEmbeddingVectorWeight(value: string | undefined): number {
  if (!value) return DEFAULT_EMBEDDING_VECTOR_WEIGHT;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_EMBEDDING_VECTOR_WEIGHT;
  return Math.max(0, Math.min(1, parsed));
}

/**
 * 进化周期（天）。夹到引擎 schema 的 [0, 30]；非数字一律回默认 1 天
 * （**不是 0** —— 0 是「不扫」，一个坏值不该把扫描整个关掉）。
 *
 * ⚠️ **必须用 `Number()`，不能用 `Number.parseInt`。** 库里可能存着小数天
 * （2026-10-31 的 1/5/10 分钟调试档位留下的：1 分钟 = 0.0006944… 天）。
 * `parseInt('0.0006944')` 返回 **0** —— 读回来就变成「不扫」，且这个错位是无声的。
 *
 * ⚠️ 并且**空值不能交给 `Number('')`**：它返回 0（有限数），于是「用户从没设过」
 * 会被当成「设成了 0 = 不扫」，默认的 1 天永远走不到 —— 界面上表现为打开工坊就是
 * 「0天（不扫）」。所以先判空串/undefined 再回默认，只有真的有值才 `Number()`。
 *
 * 【2026-11-28】调试分钟档已删（与 2026-11-01 c4cfcc743 同口径；11-02、11-22 两度
 * 恢复用于测试，测试完毕再次删除）。当时把 (0, 1) 归一到 1 天，是为了清掉存量落盘的
 * 分钟档残留（下拉里选不到，按钮却一直显示「1分钟」）。
 *
 * 【2026-11-30 第三次恢复，长驻】1/3/5 分钟档加回下拉（见 shared/skills/workshop.ts
 * 里 SKILL_WORKSHOP_SCAN_INTERVAL_MINUTE_OPTIONS 的说明）。上面那道归一**必须一并撤掉**：
 * 不撤的话「选 5 分钟 → 存 0.00347 天 → 读回被改成 1 天」，按钮显示和实际下发全都错位，
 * 分钟档形同虚设。现在 (0, 1) 的小数天原样读回；**0 仍然原样保留**（它是「不扫」，
 * 用户关掉自主进化时下发的合法值，不能被改成任何周期）。
 * 引擎侧「0-30 任意数 + 只有 0 = 关闭」的放宽不变。
 */
function parseSkillWorkshopScanIntervalDays(value: string | undefined): number {
  if (value === undefined || value.trim() === '') {
    return DEFAULT_SKILL_WORKSHOP_SCAN_INTERVAL_DAYS;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_SKILL_WORKSHOP_SCAN_INTERVAL_DAYS;
  // 0 = 不扫（关掉自主进化时下发的合法值），原样保留；(0, 1) 是分钟档，同样原样读回。
  return Math.max(0, Math.min(MAX_SKILL_WORKSHOP_SCAN_INTERVAL_DAYS, parsed));
}

/**
 * 「上一次关闭自主进化的时刻」（ISO 字符串，未关闭过 = 空字符串）。
 *
 * 2026-10-31 需求方口径：进化工坊要能直接看到这个时刻，用来核对「关掉之后到底有没有
 * 停下来」。只记录**开 → 关**这一跳（见 `setConfig`），重复写关态不刷新 —— 否则每次
 * 点一下都会把时间改掉，看得就不是「上次关闭」了。
 */
function parseIsoTimestampConfig(value: string | undefined): string {
  if (!value) return '';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : '';
}

function normalizeMemoryText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function normalizeStringIdList(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const normalized = value.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function parseStringIdList(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    return normalizeStringIdList(JSON.parse(value) as string[]);
  } catch {
    return [];
  }
}

function extractConversationSearchTerms(value: string): string[] {
  const normalized = normalizeMemoryText(value).toLowerCase();
  if (!normalized) return [];

  const terms: string[] = [];
  const seen = new Set<string>();
  const addTerm = (term: string): void => {
    const normalizedTerm = normalizeMemoryText(term).toLowerCase();
    if (!normalizedTerm) return;
    if (/^[a-z0-9]$/i.test(normalizedTerm)) return;
    if (seen.has(normalizedTerm)) return;
    seen.add(normalizedTerm);
    terms.push(normalizedTerm);
  };

  // Keep the full phrase and additionally match by per-token terms.
  addTerm(normalized);
  const tokens = normalized
    .split(/[\s,，、|/\\;；]+/g)
    .map(token => token.replace(/^['"`]+|['"`]+$/g, '').trim())
    .filter(Boolean);

  for (const token of tokens) {
    addTerm(token);
    if (terms.length >= 8) break;
  }

  return terms.slice(0, 8);
}

function normalizeMemoryMatchKey(value: string): string {
  return normalizeMemoryText(value)
    .toLowerCase()
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeMemorySemanticKey(value: string): string {
  const key = normalizeMemoryMatchKey(value);
  if (!key) return '';
  return key
    .replace(/^(?:the user|user|i am|i m|i|my|me)\s+/i, '')
    .replace(/^(?:该用户|这个用户|用户|本人|我的|我们|咱们|咱|我|你的|你)\s*/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildTokenFrequencyMap(value: string): Map<string, number> {
  const tokens = value
    .split(/\s+/g)
    .map(token => token.trim())
    .filter(Boolean);
  const map = new Map<string, number>();
  for (const token of tokens) {
    map.set(token, (map.get(token) || 0) + 1);
  }
  return map;
}

function scoreTokenOverlap(left: string, right: string): number {
  const leftMap = buildTokenFrequencyMap(left);
  const rightMap = buildTokenFrequencyMap(right);
  if (leftMap.size === 0 || rightMap.size === 0) return 0;

  let leftCount = 0;
  let rightCount = 0;
  let intersection = 0;
  for (const count of leftMap.values()) leftCount += count;
  for (const count of rightMap.values()) rightCount += count;
  for (const [token, leftValue] of leftMap.entries()) {
    intersection += Math.min(leftValue, rightMap.get(token) || 0);
  }

  const denominator = Math.min(leftCount, rightCount);
  if (denominator <= 0) return 0;
  return intersection / denominator;
}

function buildCharacterBigramMap(value: string): Map<string, number> {
  const compact = value.replace(/\s+/g, '').trim();
  if (!compact) return new Map<string, number>();
  if (compact.length <= 1) return new Map<string, number>([[compact, 1]]);

  const map = new Map<string, number>();
  for (let index = 0; index < compact.length - 1; index += 1) {
    const gram = compact.slice(index, index + 2);
    map.set(gram, (map.get(gram) || 0) + 1);
  }
  return map;
}

function scoreCharacterBigramDice(left: string, right: string): number {
  const leftMap = buildCharacterBigramMap(left);
  const rightMap = buildCharacterBigramMap(right);
  if (leftMap.size === 0 || rightMap.size === 0) return 0;

  let leftCount = 0;
  let rightCount = 0;
  let intersection = 0;
  for (const count of leftMap.values()) leftCount += count;
  for (const count of rightMap.values()) rightCount += count;
  for (const [gram, leftValue] of leftMap.entries()) {
    intersection += Math.min(leftValue, rightMap.get(gram) || 0);
  }

  const denominator = leftCount + rightCount;
  if (denominator <= 0) return 0;
  return (2 * intersection) / denominator;
}

function scoreMemorySimilarity(left: string, right: string): number {
  if (!left || !right) return 0;
  if (left === right) return 1;

  const compactLeft = left.replace(/\s+/g, '');
  const compactRight = right.replace(/\s+/g, '');
  if (compactLeft && compactLeft === compactRight) {
    return 1;
  }

  let phraseScore = 0;
  if (
    compactLeft &&
    compactRight &&
    (compactLeft.includes(compactRight) || compactRight.includes(compactLeft))
  ) {
    phraseScore =
      Math.min(compactLeft.length, compactRight.length) /
      Math.max(compactLeft.length, compactRight.length);
  }

  return Math.max(
    phraseScore,
    scoreTokenOverlap(left, right),
    scoreCharacterBigramDice(left, right),
  );
}

function scoreMemoryTextQuality(value: string): number {
  const normalized = normalizeMemoryText(value);
  if (!normalized) return 0;
  let score = normalized.length;
  if (/^(?:该用户|这个用户|用户)\s*/u.test(normalized)) {
    score -= 12;
  }
  if (/^(?:the user|user)\b/i.test(normalized)) {
    score -= 12;
  }
  if (/^(?:我|我的|我是|我有|我会|我喜欢|我偏好)/u.test(normalized)) {
    score += 4;
  }
  if (/^(?:i|i am|i'm|my)\b/i.test(normalized)) {
    score += 4;
  }
  return score;
}

function choosePreferredMemoryText(currentText: string, incomingText: string): string {
  const normalizedCurrent = truncate(normalizeMemoryText(currentText), 360);
  const normalizedIncoming = truncate(normalizeMemoryText(incomingText), 360);
  if (!normalizedCurrent) return normalizedIncoming;
  if (!normalizedIncoming) return normalizedCurrent;

  const currentScore = scoreMemoryTextQuality(normalizedCurrent);
  const incomingScore = scoreMemoryTextQuality(normalizedIncoming);
  if (incomingScore > currentScore + 1) return normalizedIncoming;
  if (currentScore > incomingScore + 1) return normalizedCurrent;
  return normalizedIncoming.length >= normalizedCurrent.length
    ? normalizedIncoming
    : normalizedCurrent;
}

function buildMemoryFingerprint(text: string): string {
  const key = normalizeMemoryMatchKey(text);
  return crypto.createHash('sha1').update(key).digest('hex');
}

function truncate(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars - 1)}…`;
}

function parseTimeToMs(input?: string | null): number | null {
  if (!input) return null;
  const timestamp = Date.parse(input);
  if (!Number.isFinite(timestamp)) return null;
  return timestamp;
}

function normalizeMessageTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * 从**本地已落库**的一条消息里取出「可以拿来当模型名用」的 model。
 *
 * 字段语义：`cowork_messages.metadata.model` 是「这条 assistant 消息实际跑的是哪个模型」，
 * 渲染层 AssistantMessageMeta → getMessageModelLabel 直接拿它显示在消息底下。
 *
 * 为什么需要它（2026-09-28 用户实机报「这块末尾的模型名词呢？我要说几次啊？」）：
 * 模型名有**两个来源**，而它们的可靠性正好相反 ——
 *   1. 引擎回灌的 chat.history：assistant 行的 model 大量是**记账标记**
 *      `delivery-mirror`（那一轮调了 message 工具投递，引擎把投递结果回写成镜像行）。
 *      它已在入口被 openclawHistory.extractGatewayHistoryEntry 拦掉，所以到这一层是**空**。
 *   2. 本地落库：真 model 是有的（日志实测 `chat.final-persist ... after=lobsterai-server/qwen3.6-flash`
 *      、`usage-event engineReported=deepseek-v4-flash-0731`）。
 * 而 replaceConversationMessages 是 **DELETE 全部 + 用 uuidv4 重插**，重插时 metadata 只保留
 * `entry.metadata`（即上面第 1 条那份、已经没了 model）—— 本地那份真 model 被整体丢掉，
 * 消息底下的模型名位置就空了。这就是「明明跑了模型，却不显示模型名」的完整成因。
 *
 * ⚠️ 不要再把这里的判据放宽或删掉：
 *   - 必须跳过 isOpenClawBookkeepingModel：把 `delivery-mirror` 当模型名回填，用户看到的
 *     就是那个字面量（2026-09-28 早些时候正是这个症状，用户已连报两次）。
 *   - 必须 parse 失败即返回 null：metadata 是 TEXT 列，历史脏值/半截 JSON 都可能存在，
 *     抛异常会让整个会话的历史替换失败。
 */
function readReusableLocalModel(metadata: unknown): string | null {
  if (typeof metadata !== 'string' || !metadata) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(metadata);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const model = (parsed as { model?: unknown }).model;
  if (typeof model !== 'string') return null;
  const trimmed = model.trim();
  if (!trimmed || isOpenClawBookkeepingModel(trimmed)) return null;
  return trimmed;
}

/**
 * 取出一条消息所属的「定时任务 run 标识」（`openclawCronRunSessionKey`）。
 *
 * 两种形态都吃：数据库列里是 JSON 字符串，权威 entry 里是已解析的 metadata 对象 ——
 * 调用方不必自己 parse。取不到（普通会话、脏 JSON、字段缺失）一律 null。
 *
 * 用途只有一个：同一轮 run 的模型兜底（见 existingModelsByRunKey 的注释）。
 */
function readCronRunSessionKey(metadata: unknown): string | null {
  let source: unknown = metadata;
  if (typeof metadata === 'string') {
    if (!metadata) return null;
    try {
      source = JSON.parse(metadata);
    } catch {
      return null;
    }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const value = (source as Record<string, unknown>)[OpenClawCronRunMetadataKey.SessionKey];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * 把本地原有的真 model 回填进即将重插的 metadata —— 只在**权威值缺失或不可用**时回填。
 *
 * 优先级是刻意的：引擎这次**明确给了真模型名**就听引擎的（那是最新一次 run 的事实），
 * 只有它没给（或缺席、或是 `delivery-mirror` 这类记账标记）时，才沿用本地上一轮存下的。
 * 判据与成因见 readReusableLocalModel 的注释，两处必须一起看。
 */
function applyReusableLocalModel(
  metadata: Record<string, unknown>,
  localModel: string | undefined,
): Record<string, unknown> {
  if (!localModel) return metadata;
  const current = typeof metadata.model === 'string' ? metadata.model.trim() : '';
  if (current && !isOpenClawBookkeepingModel(current)) return metadata;
  return { ...metadata, model: localModel };
}

function shouldAutoDeleteMemoryText(text: string): boolean {
  const normalized = normalizeMemoryText(text);
  if (!normalized) return false;
  return (
    MEMORY_ASSISTANT_STYLE_TEXT_RE.test(normalized) ||
    MEMORY_PROCEDURAL_TEXT_RE.test(normalized) ||
    isQuestionLikeMemoryText(normalized)
  );
}

// Types mirroring src/types/cowork.ts for main process use
export type CoworkSessionStatus = 'idle' | 'running' | 'completed' | 'error';
export type CoworkMessageType = 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';
export type CoworkExecutionMode = 'auto' | 'local' | 'sandbox';
export type CoworkAgentEngine = 'openclaw';

export type AgentSource = 'custom' | 'preset';

/** 数字员工入口（红点已读状态按入口独立）：sidebar=侧边栏树节点，agentsView=我的员工列表 */
export type AgentReadEntry = 'sidebar' | 'agentsView';

// 快捷命令接口
export interface QuickCommand {
  title: string;  // 引导按钮上显示的问题
  prompt: string; // 点击按钮后在输入框中回显的问题
  isDefault?: boolean; // 是否默认回显到输入框
}

export interface Agent {
  id: string;
  name: string;
  description: string;
  usageExample?: string; // 使用示例
  systemPrompt: string;
  identity: string;
  model: string;
  thinkingLevel?: string;
  workingDirectory: string;
  icon: string;
  skillIds: string[];
  subagentAllowAgentIds: string[];
  enabled: boolean;
  pinned: boolean;
  pinOrder?: number | null;
  sortOrder?: number | null;
  isDefault: boolean;
  source: AgentSource;
  presetId: string;
  dialogMainTitle?: string;
  dialogSubTitle?: string;
  quickCommands?: QuickCommand[];
  lastUsedAt?: number | null;
  /** 数字员工入口已读时间：侧边栏树节点点击时间（NULL=未点击/未读），与会话使用无关 */
  sidebarReadAt?: number | null;
  /** 数字员工入口已读时间：我的员工列表点击时间（NULL=未点击/未读），与会话使用无关 */
  agentsViewReadAt?: number | null;
  createdAt: number;
  updatedAt: number;
  marketUpdateTime?: string; // 员工市场的更新时间（所有更新），用于判断是否需要更新
  marketContentUpdateTime?: string; // 员工市场的内容更新时间（只有内容变化），用于精确判断
}

export interface CreateAgentRequest {
  id?: string;
  name: string;
  description?: string;
  usageExample?: string; // 使用示例
  systemPrompt?: string;
  identity?: string;
  model?: string;
  workingDirectory?: string;
  icon?: string;
  skillIds?: string[];
  subagentAllowAgentIds?: string[];
  source?: AgentSource;
  presetId?: string;
  dialogMainTitle?: string;
  dialogSubTitle?: string;
  quickCommands?: QuickCommand[];
  marketUpdateTime?: string; // 员工市场的更新时间（所有更新）
  marketContentUpdateTime?: string; // 员工市场的内容更新时间（只有内容变化）
}

export interface UpdateAgentRequest {
  name?: string;
  description?: string;
  usageExample?: string; // 使用示例
  systemPrompt?: string;
  identity?: string;
  model?: string;
  workingDirectory?: string;
  icon?: string;
  skillIds?: string[];
  subagentAllowAgentIds?: string[];
  enabled?: boolean;
  pinned?: boolean;
  dialogMainTitle?: string;
  dialogSubTitle?: string;
  quickCommands?: QuickCommand[]; // 快捷命令列表
  marketUpdateTime?: string; // 员工市场的更新时间（所有更新）
  marketContentUpdateTime?: string; // 员工市场的内容更新时间（只有内容变化）
  sortOrder?: number | null;
}


export interface CoworkMessageMetadata {
  toolName?: string;
  toolInput?: Record<string, unknown>;
  toolResult?: string;
  toolUseId?: string | null;
  error?: string;
  errorDetail?: CoworkErrorDetail;
  /**
   * 这条错误消息来自哪次定时任务运行（引擎 cron finished 事件里的 `jobId`）。
   *
   * 渲染侧据此把错误条按钮的**动作**从「原样重发上一条用户消息」（走普通对话轮，
   * 没有 job 上下文，引擎不会按 `delivery.mode` 投递到钉钉）换成「重跑那个任务」
   * （走 ScheduledTaskIpc.RunManually → cronJobService.runJob，投递照常）。
   * ⚠️ 两条路的按钮**文案完全相同**（都是「重试」，2026-10-19 用户拍板统一，
   * 原为「重新运行该任务」），所以别拿文案认路，认这个 cronJobId。
   * 只有 cron 出口会写它，普通对话失败一律没有。
   */
  cronJobId?: string;
  isError?: boolean;
  isStreaming?: boolean;
  isFinal?: boolean;
  /**
   * 这条 assistant 消息的流式输出被应用重启拦腰打断，终稿（含模型名）从未落地，
   * 由 interruptedStreamReconcile 在下次打开会话时收口成终态。渲染侧据此在
   * meta 行画一行小灰字「应用重启时被中断」（2026-11-25 会话 7d755520 报障，
   * 同 cron 侧 RuntimeReloaded「重启打断不是用户也不是模型的锅」口径）。
   * 只在收口路径写，正常轮次永远没有。
   */
  interruptedByRestart?: boolean;
  /**
   * 这一轮是**用户亲手点停止**收的尾（2026-12-01 诊断包 4eab20b0 配套）。
   *
   * 只由 stopSession 写在这一轮最后一条消息上，落库。它存在的唯一理由是给
   * resetRunningSessions 的「被打断轮」补标做排除：用户手动停掉的轮与「应用退出
   * 打断的轮」尾部形状**一模一样**（user → thinking / tool_use，后面没有正文），
   * 光看形状分不出来 —— 而前者是用户的本意，不该报错、更不该自动重试。
   * 之前靠「会话状态还是 running」区分，可正常退出时 stopSession 会把状态改成
   * idle，被打断的轮因此永远扫不到。正常跑完的轮、被应用打断的轮都没有这个字段。
   */
  stoppedByUser?: boolean;
  /**
   * 这一轮是**被应用退出打断**的（2026-12-03 诊断包 26081fbc 配套）。
   *
   * 与 stoppedByUser 是一对互斥的孪生：那个记「用户本意」，这个记「被动打断」。
   * 只由退出流程（stopAllSessions → stopSession(…, 'app-quit')）写在本轮的 **user 消息**上。
   *
   * 为什么形状判据不够：启动对账原先只认「尾部是 tool_use / 已收尾 thinking」，前提是这一轮
   * 已经落了半成品。可模型请求发出去到第一个字回来之间可能很久，这期间库里本轮只有那条
   * user 消息 —— 在这里被打断，尾部就是 user 自己，形状上与「刚发出去、还没开始跑」没有
   * 区别。本案「你好」引擎 14:09:05 发出请求、14:09:40 用户退出，零产出，重开两次毫无提示。
   */
  cutOffByAppQuit?: boolean;
  /** 被应用退出打断的那一刻（cutOffByAppQuit 配套）。补标的报错用它当时间戳，耗时不含停机时间。 */
  cutOffAt?: number;
  /** 工具调用参数还在流式生成中（引擎 phase: input_delta，上游同名字段）。 */
  isGenerating?: boolean;
  /** 参数流式期间的实时 +N/-N 行数（引擎 input_delta 事件 diff 字段）。 */
  liveEditDiff?: { added: number; removed: number };
  isCommentary?: boolean;
  skillIds?: string[];
  /**
   * 2026-11-24 文字点名技能仲裁（用户拍板「提示信息在产出文件下方」）：路由赢过
   * 用户点名时随最终 assistant 消息下发，渲染层据此在产出文件下方画小灰字提示
   * 「说明一下路由：…没用上」。普通轮次无此字段。
   */
  skillRouteNotice?: {
    namedSkillId: string;
    routedSkillId: string;
    namedDisplayName: string;
    routedDisplayName: string;
  };
  /**
   * 本轮被自愈重驱作废的正文（2026-11-16 会话 ca7155df）：几何校验/裸 SVG 等
   * 「引擎报正常、客户端判不合格」的重驱会在同一轮追加新的思考 + 正文 + 卡片，
   * 旧正文与它 embed 的卡片由此标记退出正文区，只在可折叠过程区里留痕。
   */
  supersededByRecovery?: boolean;
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  imageEdits?: import('../shared/imageEditing/types').ImageEditMessageSnapshot[];
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
  contextPercent?: number;
  model?: string;
  agentName?: string;
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  localMediaAttachments?: Array<{
    localPath: string;
    mimeType?: string;
    name?: string;
  }>;
  [key: string]: unknown;
}

export interface CoworkMessage {
  id: string;
  type: CoworkMessageType;
  content: string;
  timestamp: number;
  metadata?: CoworkMessageMetadata;
}

export interface CoworkConversationReplacementEntry {
  role: 'user' | 'assistant';
  text: string;
  metadata?: Record<string, unknown>;
  timestamp?: number;
}

export interface CoworkMessageReplacementEntry {
  type: CoworkMessageType;
  content: string;
  metadata?: Record<string, unknown>;
  timestamp?: number;
}

export interface CoworkSession {
  id: string;
  title: string;
  claudeSessionId: string | null;
  status: CoworkSessionStatus;
  pinned: boolean;
  pinOrder?: number | null;
  cwd: string;
  systemPrompt: string;
  modelOverride: string;
  thinkingLevel?: string;
  executionMode: CoworkExecutionMode;
  activeSkillIds: string[];
  agentId: string;
  scheduledTaskId?: string | null;
  /** 结果被播报进本会话的那个定时任务（本会话自己不属于它）。见 sqliteStore 的
   * attributed_task_id 迁移注释。 */
  attributedTaskId?: string | null;
  messages: CoworkMessage[];
  /** Offset of the first loaded message in the full message history. */
  messagesOffset: number;
  /** Total number of messages stored for this session. */
  totalMessages: number;
  parentSessionId?: string | null;
  forkedFromMessageId?: string | null;
  forkedAt?: number | null;
  forkMode?: CoworkForkModeType;
  forkWorkspacePath?: string | null;
  forkGitBranch?: string | null;
  forkGitBaseRef?: string | null;
  goal?: CoworkGoal | null;
  createdAt: number;
  updatedAt: number;
}

export interface UpsertSubagentChildSessionOptions {
  id: string;
  parentSessionId: string;
  childSessionKey: string;
  agentId: string;
  title: string;
  task?: string | null;
  status?: CoworkSessionStatus;
  createdAt?: number;
}

export interface CoworkSessionSummary {
  id: string;
  title: string;
  status: CoworkSessionStatus;
  pinned: boolean;
  pinOrder?: number | null;
  agentId: string;
  imPlatform?: Platform | null;
  parentSessionId?: string | null;
  scheduledTaskId?: string | null;
  /** 结果被播报进本会话的那个定时任务（本会话自己不属于它）。 */
  attributedTaskId?: string | null;
  forkedAt?: number | null;
  forkMode?: CoworkForkModeType;
  goal?: CoworkGoal | null;
  createdAt: number;
  updatedAt: number;
}

export type CoworkUserMemoryStatus = 'created' | 'stale' | 'deleted';

export interface CoworkUserMemory {
  id: string;
  text: string;
  confidence: number;
  isExplicit: boolean;
  status: CoworkUserMemoryStatus;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number | null;
}

export interface CoworkUserMemorySource {
  id: string;
  memoryId: string;
  sessionId: string | null;
  messageId: string | null;
  role: 'user' | 'assistant' | 'tool' | 'system';
  isActive: boolean;
  createdAt: number;
}

export interface CoworkUserMemorySourceInput {
  sessionId?: string;
  messageId?: string;
  role?: 'user' | 'assistant' | 'tool' | 'system';
}

export interface CoworkUserMemoryStats {
  total: number;
  created: number;
  stale: number;
  deleted: number;
  explicit: number;
  implicit: number;
}

export interface CoworkConversationSearchRecord {
  sessionId: string;
  title: string;
  updatedAt: number;
  url: string;
  human: string;
  assistant: string;
}

export interface CoworkConfig {
  workingDirectory: string;
  systemPrompt: string;
  executionMode: CoworkExecutionMode;
  agentEngine: CoworkAgentEngine;
  memoryEnabled: boolean;
  memoryImplicitUpdateEnabled: boolean;
  memoryLlmJudgeEnabled: boolean;
  memoryGuardLevel: CoworkMemoryGuardLevel;
  memoryUserMemoriesMaxItems: number;
  skipMissedJobs: boolean;
  openClawHeartbeatEnabled: boolean;
  embeddingEnabled: boolean;
  embeddingProvider: string;
  embeddingModel: string;
  embeddingLocalModelPath: string;
  embeddingVectorWeight: number;
  embeddingRemoteBaseUrl: string;
  embeddingRemoteApiKey: string;
  dreamingEnabled: boolean;
  dreamingFrequency: string;
  dreamingModel: string;
  dreamingTimezone: string;
  /**
   * 技能自进化（进化工坊）的「自主进化」开关。见 shared/skills/workshop.ts 的
   * SKILL_WORKSHOP_AUTONOMOUS_*：开 → 引擎侧 skills.workshop.autonomous.mode = propose，
   * 关 → off。
   *
   * 默认 true 的两个理由：① 原型上这个开关是开着的；② 引擎不管这个字段时默认是 auto
   * （提案过扫描后**自动应用**），对带审核队列的客户端来说比 propose 更激进——显式写
   * propose 反而更安全。
   */
  skillWorkshopAutonomousEnabled: boolean;
  /**
   * 自动扫描历史会话的间隔天数（引擎侧 `skills.workshop.autonomous.historyScanIntervalDays`），
   * 界面上是顶栏那个「1天 ⌄」。
   *
   * ⚠️ **2026-10-26：这才是「扫不扫」的开关**。引擎侧 `autonomous.mode` 只管扫出来的提案
   * 是待审还是自动应用；扫描本身由这个字段控制，**0 = 不扫**（详见 shared/skills/workshop.ts
   * 里 SKILL_WORKSHOP_SCAN_INTERVAL_DAY_OPTIONS 的说明）。默认 1 天；关掉「自主进化」时
   * 下发层（openclawConfigSync）会显式发 0。
   */
  skillWorkshopScanIntervalDays: number;
  /**
   * 「上一次关闭自主进化的时刻」（ISO 字符串，从未关闭过 = 空字符串）。
   *
   * 2026-10-31 需求方口径：工坊调试面板要直接展示这个时刻。由 `setConfig` 在
   * `skillWorkshopAutonomousEnabled` **由开变关**的那一刻写入（见那里的注释），
   * 重复写关态不刷新。**仅供界面核对，不参与任何下发或判定。**
   */
  skillWorkshopLastDisabledAt: string;
}

export type CoworkConfigUpdate = Partial<Pick<
CoworkConfig,
  | 'workingDirectory'
  | 'executionMode'
  | 'agentEngine'
  | 'memoryEnabled'
  | 'memoryImplicitUpdateEnabled'
  | 'memoryLlmJudgeEnabled'
  | 'memoryGuardLevel'
  | 'memoryUserMemoriesMaxItems'
  | 'skipMissedJobs'
  | 'openClawHeartbeatEnabled'
  | 'embeddingEnabled'
  | 'embeddingProvider'
  | 'embeddingModel'
  | 'embeddingLocalModelPath'
  | 'embeddingVectorWeight'
  | 'embeddingRemoteBaseUrl'
  | 'embeddingRemoteApiKey'
  | 'dreamingEnabled'
  | 'dreamingFrequency'
  | 'dreamingModel'
  | 'dreamingTimezone'
  | 'skillWorkshopAutonomousEnabled'
  | 'skillWorkshopScanIntervalDays'
  // 只由 setConfig 内部在「开 → 关」时写；外部传值会被忽略语义覆盖，见那里的注释。
  | 'skillWorkshopLastDisabledAt'
>>;

export type PluginSource = 'npm' | 'clawhub' | 'git' | 'local' | 'openclaw';

export interface UserInstalledPlugin {
  pluginId: string;
  source: PluginSource;
  spec: string;
  registry?: string;
  version?: string;
  enabled: boolean;
  installedAt: number;
  config?: Record<string, unknown>;
}


let cachedDefaultSystemPrompt: string | null = null;

const getDefaultSystemPrompt = (): string => {
  if (cachedDefaultSystemPrompt !== null) {
    return cachedDefaultSystemPrompt;
  }
  try {
    const promptPath = path.join(app.getAppPath(), 'resources', 'SYSTEM_PROMPT.md');
    cachedDefaultSystemPrompt = fs.readFileSync(promptPath, 'utf-8');
  } catch {
    cachedDefaultSystemPrompt = '';
  }
  return cachedDefaultSystemPrompt;
};

interface CoworkMessageRow {
  id: string;
  type: string;
  content: string;
  metadata: string | null;
  created_at: number;
  sequence: number | null;
}

interface CoworkContinuityCapsuleRow {
  session_id: string;
  version: number;
  revision: number;
  capsule_json: string;
  updated_at: number;
  last_source: string;
  last_compacted_at: number | null;
}

interface CoworkForkSessionOptions {
  sourceSessionId: string;
  forkMode?: CoworkForkModeType;
  forkedFromMessageId?: string | null;
  title?: string;
  cwdOverride?: string;
  workspacePath?: string | null;
  gitBranch?: string | null;
  gitBaseRef?: string | null;
  contextMessages?: CoworkForkContextMessage[];
}

export interface CoworkForkContextMessage {
  content: string;
  metadata: CoworkMessageMetadata;
}

interface CoworkForkBoundary {
  sequence: number | null;
  createdAt: number;
}

interface CoworkUserMemoryRow {
  id: string;
  text: string;
  fingerprint: string;
  confidence: number;
  is_explicit: number;
  status: string;
  created_at: number;
  updated_at: number;
  last_used_at: number | null;
}

interface CoworkSessionSummaryRow {
  id: string;
  title: string;
  status: string;
  pinned: number | null;
  pin_order: number | null;
  agent_id: string | null;
  im_platform?: string | null;
  scheduled_task_id?: string | null;
  attributed_task_id?: string | null;
  parent_session_id?: string | null;
  forked_at?: number | null;
  fork_mode?: string | null;
  goal_json?: string | null;
  created_at: number;
  updated_at: number;
}

interface CoworkSessionSearchOptions {
  query: string;
  limit?: number;
  offset?: number;
  agentId?: string;
}

export class CoworkStore {
  private db: Database.Database;
  private agentUsageReconciled = false;
  private readonly sessionProjectionNotifications: SessionProjectionNotifications;
  private readonly knownIMPlatforms = new Set<string>(PlatformRegistry.platforms);
  /**
   * 写入 owner_account_key 列时填的值。
   *
   * 账号隔离已下线（2026-10-08）：读侧不再按它过滤，各账号的数据互相可见。
   * 列本身不能删 —— cowork_config / user_plugins 的唯一约束是
   * (owner_account_key, <id>) 复合主键，写别的值会让同一 key 在库里留下新旧两行。
   * 默认落 'local'（未登录），不传回调的调用方（测试、离线脚本）保持原行为。
   */
  private readonly getOwnerAccountKey: () => string;

  constructor(db: Database.Database, options?: { getOwnerAccountKey?: () => string }) {
    this.db = db;
    this.getOwnerAccountKey = options?.getOwnerAccountKey ?? (() => LOCAL_ACCOUNT_OWNER_KEY);
    this.sessionProjectionNotifications = new SessionProjectionNotifications({
      runTransaction: operation => this.db.transaction(operation)(),
      isInTransaction: () => this.db.inTransaction,
      readProjection: sessionId => this.getOne<SessionProjection>(
        `SELECT title, agent_id AS agentId,
          created_at AS createdAt, updated_at AS updatedAt
         FROM cowork_sessions WHERE id = ?`,
        [sessionId],
      ),
    });
    this.ensureContinuityCapsuleTable();
  }

  onSessionProjectionChanges(listener: (changes: SessionProjectionChanges) => void): () => void {
    return this.sessionProjectionNotifications.subscribe(listener);
  }

  /** All outer transactions containing session writes must use this boundary. */
  runSessionTransaction<T>(operation: () => T): T {
    return this.sessionProjectionNotifications.transaction(operation);
  }

  private writeSessionProjections<T>(sessionIds: readonly string[], operation: () => T): T {
    return this.runSessionTransaction(() => {
      this.sessionProjectionNotifications.capture(sessionIds);
      const result = operation();
      reconcileAgentUsage(this.db, sessionIds);
      return result;
    });
  }

  private ensureContinuityCapsuleTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cowork_session_capsules (
        session_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        capsule_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        last_source TEXT NOT NULL,
        last_compacted_at INTEGER,
        FOREIGN KEY (session_id) REFERENCES cowork_sessions(id) ON DELETE CASCADE
      );
    `);
  }

  private getOne<T>(sql: string, params: (string | number | null)[] = []): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  private getAll<T>(sql: string, params: (string | number | null)[] = []): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  private mapConversationMessageRows(sessionId: string, rows: CoworkMessageRow[]): CoworkMessage[] {
    return rows.map(row => {
      let metadata: Record<string, unknown> | undefined;
      if (row.metadata) {
        try {
          metadata = JSON.parse(row.metadata);
        } catch {
          console.warn(
            `[CoworkStore] corrupt metadata detected for message ${row.id} in session ${sessionId}, discarding metadata`,
          );
        }
      }
      return {
        id: row.id,
        type: row.type as CoworkMessageType,
        content: row.content,
        timestamp: row.created_at,
        metadata,
      };
    });
  }

  private escapeLikePattern(value: string): string {
    return value.replace(/[\\%_]/g, (match) => `\\${match}`);
  }

  private hasIMSessionMappingsTable(): boolean {
    const row = this.db
      .prepare("SELECT 1 AS exists_flag FROM sqlite_master WHERE type = 'table' AND name = 'im_session_mappings'")
      .get() as { exists_flag?: number } | undefined;
    return !!row;
  }

  private getSessionSummaryColumns(sessionAlias = 's'): string {
    const imPlatformColumn = this.hasIMSessionMappingsTable()
      ? `(
          SELECT m.platform
          FROM im_session_mappings m
          WHERE m.cowork_session_id = ${sessionAlias}.id
          ORDER BY m.last_active_at DESC
          LIMIT 1
        ) AS im_platform`
      : 'NULL AS im_platform';

    return `${sessionAlias}.id, ${sessionAlias}.title, ${sessionAlias}.scheduled_task_id,
      ${sessionAlias}.attributed_task_id,
      ${sessionAlias}.status, ${sessionAlias}.pinned, ${sessionAlias}.pin_order,
      ${sessionAlias}.agent_id, ${imPlatformColumn},
      ${sessionAlias}.parent_session_id, ${sessionAlias}.forked_at, ${sessionAlias}.fork_mode,
      ${sessionAlias}.goal_json,
      ${sessionAlias}.created_at, ${sessionAlias}.updated_at`;
  }

  private normalizeIMPlatform(value: string | null | undefined): Platform | null {
    const platform = value?.trim();
    if (!platform) return null;
    if (this.knownIMPlatforms.has(platform)) return platform as Platform;
    return PlatformRegistry.platformOfChannel(platform) ?? null;
  }

  private parseGoalJson(value: string | null | undefined): CoworkGoal | null {
    if (!value) return null;
    try {
      return normalizeCoworkGoal(JSON.parse(value));
    } catch (error) {
      console.warn('[CoworkStore] Failed to parse goal_json:', error);
      return null;
    }
  }

  private serializeGoal(goal: CoworkGoal | null | undefined): string | null {
    return goal ? JSON.stringify(goal) : null;
  }

  private mapSessionSummaryRow(row: CoworkSessionSummaryRow): CoworkSessionSummary {
    return {
      id: row.id,
      title: row.title,
      status: row.status as CoworkSessionStatus,
      pinned: Boolean(row.pinned),
      pinOrder: row.pin_order ?? null,
      agentId: row.agent_id || 'main',
      imPlatform: this.normalizeIMPlatform(row.im_platform),
      scheduledTaskId: row.scheduled_task_id?.trim() || null,
      attributedTaskId: row.attributed_task_id?.trim() || null,
      parentSessionId: row.parent_session_id ?? null,
      forkedAt: row.forked_at ?? null,
      forkMode: (row.fork_mode as CoworkForkModeType | undefined) ?? CoworkForkMode.None,
      goal: this.parseGoalJson(row.goal_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private upsertConfig(key: string, value: string, now: number): void {
    // 主键是 (owner_account_key, key) 复合键（历史遗留）。账号隔离已下线，owner
    // 只作为主键的一部分写入，读侧不再按它过滤。
    this.db
      .prepare(
        `INSERT INTO cowork_config (owner_account_key, key, value, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(owner_account_key, key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`,
      )
      .run(this.getOwnerAccountKey(), key, value, now);
  }

  createSession(
    title: string,
    cwd: string,
    systemPrompt: string = '',
    executionMode: CoworkExecutionMode = 'local',
    activeSkillIds: string[] = [],
    agentId: string = 'main',
    modelOverride: string = '',
    options: { scheduledTaskId?: string | null } = {},
  ): CoworkSession {
    const id = uuidv4();
    const now = Date.now();
    const scheduledTaskId = options.scheduledTaskId?.trim() || null;

this.writeSessionProjections([id], () => {
      this.db
        .prepare(
          `
        INSERT INTO cowork_sessions (id, title, claude_session_id, scheduled_task_id, status, cwd, system_prompt, model_override, execution_mode, active_skill_ids, agent_id, pinned, owner_account_key, created_at, updated_at)
        VALUES (?, ?, NULL, ?, 'idle', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
      `,
        )
        .run(
          id,
          title,
          scheduledTaskId,
          cwd,
          systemPrompt,
          modelOverride,
          executionMode,
          JSON.stringify(activeSkillIds),
          agentId,
          this.getOwnerAccountKey(),
          now,
          now,
        );
    });

    return {
      id,
      title,
      claudeSessionId: null,
      status: 'idle',
      pinned: false,
      pinOrder: null,
      cwd,
      systemPrompt,
      modelOverride,
      executionMode,
      activeSkillIds,
      agentId,
      scheduledTaskId,
      messages: [],
      messagesOffset: 0,
      totalMessages: 0,
      parentSessionId: null,
      forkedFromMessageId: null,
      forkedAt: null,
      forkMode: CoworkForkMode.None,
      forkWorkspacePath: null,
      forkGitBranch: null,
      forkGitBaseRef: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  getSession(id: string, messageLimit = COWORK_MESSAGE_PAGE_SIZE): CoworkSession | null {
    interface SessionRow {
      id: string;
      title: string;
      claude_session_id: string | null;
      status: string;
      pinned?: number | null;
      pin_order?: number | null;
      cwd: string;
      system_prompt: string;
      model_override?: string | null;
      execution_mode?: string | null;
      active_skill_ids?: string | null;
      agent_id?: string | null;
      scheduled_task_id?: string | null;
      attributed_task_id?: string | null;
      goal_json?: string | null;
      created_at: number;
      updated_at: number;
    }

    const row = this.getOne<SessionRow>(
      `
      SELECT id, title, claude_session_id, status, pinned, pin_order, cwd, system_prompt, model_override, execution_mode, active_skill_ids, agent_id, scheduled_task_id, attributed_task_id, goal_json, created_at, updated_at
      FROM cowork_sessions
      WHERE id = ?
    `,
      [id],
    );

    if (!row) return null;

    const totalMessages = this.countSessionMessages(id);
    const messageOffset = Math.max(0, totalMessages - messageLimit);
    const messages =
      messageOffset > 0
        ? this.getPagedSessionMessages(id, messageLimit, messageOffset)
        : this.getSessionMessages(id);

    let activeSkillIds: string[] = [];
    if (row.active_skill_ids) {
      try {
        activeSkillIds = JSON.parse(row.active_skill_ids);
      } catch (e) {
        console.error('[CoworkStore] Failed to parse active_skill_ids for session', id, e);
        activeSkillIds = [];
      }
    }

    return {
      id: row.id,
      title: row.title,
      claudeSessionId: row.claude_session_id,
      status: row.status as CoworkSessionStatus,
      pinned: Boolean(row.pinned),
      pinOrder: row.pin_order ?? null,
      cwd: row.cwd,
      systemPrompt: row.system_prompt,
      modelOverride: row.model_override || '',
      executionMode: (row.execution_mode as CoworkExecutionMode) || 'local',
      activeSkillIds,
      agentId: row.agent_id || 'main',
      scheduledTaskId: row.scheduled_task_id?.trim() || null,
      attributedTaskId: row.attributed_task_id?.trim() || null,
      messages,
      messagesOffset: messageOffset,
      totalMessages,
      ...this.getSessionForkMetadata(row.id),
      goal: this.parseGoalJson(row.goal_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  getSessionIdByScheduledTaskId(scheduledTaskId: string, agentId: string): string | null {
    const normalizedTaskId = scheduledTaskId.trim();
    const normalizedAgentId = agentId.trim() || AgentId.Main;
    if (!normalizedTaskId) return null;

    const row = this.getOne<{ id: string }>(
      `SELECT id
       FROM cowork_sessions
       WHERE scheduled_task_id = ?
         AND parent_session_id IS NULL
         AND COALESCE(NULLIF(TRIM(agent_id), ''), ?) = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [normalizedTaskId, AgentId.Main, normalizedAgentId],
    );
    return row?.id ?? null;
  }

  /**
   * 该定时任务名下**全部**本地 "[定时]" 会话的 id。
   *
   * 与 getSessionIdByScheduledTaskId 的差别只在「全部」：那个方法只取最近一条
   * （ORDER BY created_at DESC LIMIT 1），所以一个任务留下过两条会话时，旧的那些
   * 既不会被复用、也从来没被回收过 —— 侧边栏就一直多挂着点进去没有归属的壳。
   *
   * 任务改走 IM 播报后要回收本地会话，必须按这个口径删干净。
   */
  listSessionIdsByScheduledTaskId(scheduledTaskId: string, agentId: string): string[] {
    return this.listScheduledTaskSessions(scheduledTaskId, agentId).map((session) => session.id);
  }

  /**
   * 与 listSessionIdsByScheduledTaskId 同口径（同一批会话），但连标题一起取。
   *
   * 为什么要标题：任务改名后要回写这些会话的标题，而**只有自动生成的那几条**该改
   * ——判据是标题里的 `[定时] ` 前缀（用户手动重命名过的没有前缀）。分两趟查会把
   * 同一批行读两遍。
   */
  listScheduledTaskSessions(
    scheduledTaskId: string,
    agentId: string,
  ): Array<{ id: string; title: string }> {
    const normalizedTaskId = scheduledTaskId.trim();
    const normalizedAgentId = agentId.trim() || AgentId.Main;
    if (!normalizedTaskId) return [];

    return this.getAll<{ id: string; title: string }>(
      `SELECT id, title
       FROM cowork_sessions
       WHERE scheduled_task_id = ?
         AND parent_session_id IS NULL
         AND COALESCE(NULLIF(TRIM(agent_id), ''), ?) = ?`,
      [normalizedTaskId, AgentId.Main, normalizedAgentId],
    );
  }

  /**
   * 记下「本会话承载了哪个定时任务的结果」—— 任务把结果播报进一个 IM 会话时调用。
   *
   * 只写归属，**不碰 scheduled_task_id**：那个列的意思是「本会话就是任务自己的
   * 会话」，侧边栏据此把它渲染成任务行、并去掉 IM 平台的图标和标签
   * （AgentTaskRow 的 imPlatformLogo/Label 三元判），IM 会话必须留空。
   *
   * 一个 IM 会话可能被多个任务播报，只记最近一次 —— 输入框底部只有一个位置。
   * 取回来的任务也可能已经被删，展示层查不到就自然回落（等价于没有这条归属）。
   */
  setSessionAttributedTaskId(sessionId: string, taskId: string): void {
    const normalizedSessionId = sessionId.trim();
    const normalizedTaskId = taskId.trim();
    if (!normalizedSessionId || !normalizedTaskId) return;

    // 值没变就直接收工。ChannelSessionSync 的轮询每 10 秒会对**同一个 run** 重新
    // 归属一次（2026-09-28 实机：同一对 job/session 从 08:14:25 起每 10 秒一条
    // "cron run attributed to its IM conversation"，连续十几分钟），无条件 UPDATE
    // 会让会话投影通知也跟着每 10 秒响一次，渲染层白刷一遍会话列表。
    const current = this.getOne<{ attributed_task_id: string | null }>(
      'SELECT attributed_task_id FROM cowork_sessions WHERE id = ?',
      [normalizedSessionId],
    );
    if ((current?.attributed_task_id?.trim() || '') === normalizedTaskId) return;

    this.writeSessionProjections([normalizedSessionId], () => {
      this.db
        .prepare(
          `UPDATE cowork_sessions
           SET attributed_task_id = ?
           WHERE id = ?`,
        )
        .run(normalizedTaskId, normalizedSessionId);
    });
  }

  /**
   * 反查「承载了某个定时任务播报的 IM 会话」—— setSessionAttributedTaskId 的读侧。
   *
   * 为什么必须有这条反查：IM 播报型任务的会话归属**只**写在这一列上
   * （scheduled_task_id 刻意留空，理由见 setSessionAttributedTaskId），而运行历史
   * 弹窗手里只有引擎给的 run sessionKey、没有会话 id。缺了这条反查，弹窗就只能让
   * 引擎现造一份 transient 会话 —— 那份只有 user/assistant，客户端落库的 system
   * 报错（余额不足、限流、超时）根本不在里面，于是同一个失败在列表行和详情里写成
   * 两句话（2026-11-06 客户实机：列表「当前余额不足」，详情「模型这一轮没有生成
   * 回复」）。
   *
   * 一个 IM 会话可能承载多个任务的播报，写入侧只记最近一次 —— 这里同口径取最近更新
   * 的那条。任务后来被别的任务覆盖归属时查不到，调用方回落引擎历史，不会指错会话。
   */
  getSessionIdByAttributedTaskId(taskId: string): string | null {
    const normalizedTaskId = taskId.trim();
    if (!normalizedTaskId) return null;

    const row = this.getOne<{ id: string }>(
      `SELECT id
       FROM cowork_sessions
       WHERE attributed_task_id = ?
         AND parent_session_id IS NULL
       ORDER BY updated_at DESC, id DESC
       LIMIT 1`,
      [normalizedTaskId],
    );
    return row?.id ?? null;
  }

  /**
   * 把某个定时任务的「归属会话」换成另一条会话（超限卡片「新建对话」那条路）。
   *
   * 为什么需要换绑：任务结果落到哪条本地会话由两条绑定决定 —— 内存里
   * ChannelSessionSync 的 `cron:<jobId>` 与这一列 `scheduled_task_id`；解析入口
   * `getSessionIdByScheduledTaskId` **要求 `parent_session_id IS NULL`**（见上面那条 SQL）。
   * 而 fork 出来的新会话 parent 非空、scheduled_task_id 为空，天然不被认作该任务的会话
   * —— 不换绑的话，用户开了新对话，任务下一次运行还是落回那个已经装不下的旧会话
   *（2026-10-14 用户实证）。
   *
   * 与 `setSessionAttributedTaskId` 的区别：那个写 `attributed_task_id`（IM 会话的播报
   * 归属），**不碰**这一列 —— 这一列的意思是「本会话就是任务自己的会话」。
   *
   * 三件事必须一起做，少一件就会在某个时机退回旧行为：
   *   1. 新会话接任：写 scheduled_task_id；
   *   2. **提升**：把 `parent_session_id` 清空 —— 不清的话进程重启后内存缓存转冷，
   *      `getSessionIdByScheduledTaskId` 查不到它，任务会**再建一个 `[定时]` 壳**；
   *      血缘不丢，`fork_mode` / `forked_at` / `forked_from_message_id` 三列仍在；
   *   3. 同一 (jobId, agentId) 名下**其余**会话一律摘掉绑定（用户可能连点两次
   *      「新建对话」），否则那几条仍会在缓存转冷后参与解析。
   *
   * 旧会话本身**保留**（用户拍板：留作普通历史，不删对话），标题的 `[定时] ` 前缀
   * 由调用方降级 —— 否则侧边栏会同时出现两行定时任务。
   *
   * @returns 接任前的会话 id（从来没有过则为 null），调用方据此定位要降级的旧会话。
   */
  rebindScheduledTaskSession(params: {
    scheduledTaskId: string;
    agentId: string;
    newSessionId: string;
  }): string | null {
    const normalizedTaskId = params.scheduledTaskId.trim();
    const normalizedSessionId = params.newSessionId.trim();
    const normalizedAgentId = params.agentId.trim() || AgentId.Main;
    if (!normalizedTaskId || !normalizedSessionId) return null;

    const previousSessionId = this.getSessionIdByScheduledTaskId(
      normalizedTaskId,
      normalizedAgentId,
    );
    if (previousSessionId === normalizedSessionId) return previousSessionId;

    const affectedSessionIds = [
      ...this.listSessionIdsByScheduledTaskId(normalizedTaskId, normalizedAgentId),
      normalizedSessionId,
    ];
    this.writeSessionProjections(affectedSessionIds, () => {
      // 1 + 3：同一 (任务, agent) 名下的旧会话一律摘掉绑定。
      this.db
        .prepare(
          `UPDATE cowork_sessions
           SET scheduled_task_id = NULL
           WHERE scheduled_task_id = ?
             AND COALESCE(NULLIF(TRIM(agent_id), ''), ?) = ?
             AND id <> ?`,
        )
        .run(normalizedTaskId, AgentId.Main, normalizedAgentId, normalizedSessionId);
      // 2：新会话接任，并**提升**（清 parent_session_id）—— 见上面第 2 点。
      this.db
        .prepare(
          `UPDATE cowork_sessions
           SET scheduled_task_id = ?, parent_session_id = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(normalizedTaskId, Date.now(), normalizedSessionId);
    });
    return previousSessionId;
  }

  getContinuityCapsule(sessionId: string): CoworkContinuityCapsule | null {
    const row = this.getOne<CoworkContinuityCapsuleRow>(
      `
      SELECT session_id, version, revision, capsule_json, updated_at, last_source, last_compacted_at
      FROM cowork_session_capsules
      WHERE session_id = ?
    `,
      [sessionId],
    );
    if (!row) return null;
    try {
      const capsule = JSON.parse(row.capsule_json) as CoworkContinuityCapsule;
      return {
        ...capsule,
        sessionId: row.session_id,
        version: 1,
        revision: row.revision,
        updatedAt: row.updated_at,
        lastSource: row.last_source as CoworkContinuityCapsule['lastSource'],
        completedFacts: Array.isArray(capsule.completedFacts) ? capsule.completedFacts : [],
        ...(row.last_compacted_at != null ? { lastCompactedAt: row.last_compacted_at } : {}),
      };
    } catch (error) {
      console.warn(`[CoworkStore] corrupt continuity capsule detected for session ${sessionId}, ignoring capsule.`, error);
      return null;
    }
  }

  upsertContinuityCapsule(sessionId: string, capsule: CoworkContinuityCapsule): void {
    this.db
      .prepare(
        `
      INSERT INTO cowork_session_capsules (
        session_id, version, revision, capsule_json, updated_at, last_source, last_compacted_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        version = excluded.version,
        revision = excluded.revision,
        capsule_json = excluded.capsule_json,
        updated_at = excluded.updated_at,
        last_source = excluded.last_source,
        last_compacted_at = excluded.last_compacted_at
    `,
      )
      .run(
        sessionId,
        capsule.version,
        capsule.revision,
        JSON.stringify(capsule),
        capsule.updatedAt,
        capsule.lastSource,
        capsule.lastCompactedAt ?? null,
      );
  }

  deleteContinuityCapsules(sessionIds: string[]): void {
    const uniqueIds = Array.from(new Set(sessionIds.filter(Boolean)));
    if (uniqueIds.length === 0) return;
    const placeholders = uniqueIds.map(() => '?').join(',');
    this.db.prepare(`DELETE FROM cowork_session_capsules WHERE session_id IN (${placeholders})`).run(...uniqueIds);
  }

  /**
   * 把源会话的连续性胶囊整行复制给新会话。
   *
   * `anchorBridge` 只给交接模式（capsule-only）用：交接的入口不止「压缩完仍然很满」
   * 那一个，「上下文写满」那张卡片的「新建对话」是在**源会话压根没压缩过**的状态下
   * 走的（用户明确要求那条路不要压缩）。而胶囊桥有前置条件 ——
   * `buildContinuityCapsuleBridge` 第一句就是 `if (!capsule?.lastCompactedAt) return ''`
   *（openclawRuntimeAdapter）—— 空着就等于新会话什么都带不过去，用户看到的是一个
   * 白板新会话。这里补一个锚点（用 fork 时刻），让这份胶囊在新会话首轮被注入。
   *
   * 已经压过的源会话不动：它自己的 lastCompactedAt 才是真值，覆盖反而会把
   * 「全量桥只注入一次」的节流判断（continuityFullBridgeCompactedAtBySession）打乱。
   */
  private copyContinuityCapsuleToFork(
    sourceSessionId: string,
    forkedSessionId: string,
    timestamp: number,
    options: { anchorBridge?: boolean } = {},
  ): void {
    const source = this.getContinuityCapsule(sourceSessionId);
    if (!source) return;
    const copied: CoworkContinuityCapsule = {
      ...source,
      sessionId: forkedSessionId,
      revision: 1,
      updatedAt: timestamp,
      lastSource: ContinuityCapsuleSource.Fork,
      ...(options.anchorBridge && !source.lastCompactedAt ? { lastCompactedAt: timestamp } : {}),
    };
    this.upsertContinuityCapsule(forkedSessionId, copied);
  }

  private getSessionForkMetadata(id: string): Pick<
    CoworkSession,
    | 'parentSessionId'
    | 'forkedFromMessageId'
    | 'forkedAt'
    | 'forkMode'
    | 'forkWorkspacePath'
    | 'forkGitBranch'
    | 'forkGitBaseRef'
  > {
    try {
      const row = this.db
        .prepare(
          `
          SELECT parent_session_id, forked_from_message_id, forked_at, fork_mode,
                 fork_workspace_path, fork_git_branch, fork_git_base_ref
          FROM cowork_sessions
          WHERE id = ?
        `,
        )
        .get(id) as
        | {
            parent_session_id?: string | null;
            forked_from_message_id?: string | null;
            forked_at?: number | null;
            fork_mode?: string | null;
            fork_workspace_path?: string | null;
            fork_git_branch?: string | null;
            fork_git_base_ref?: string | null;
          }
        | undefined;

      return {
        parentSessionId: row?.parent_session_id ?? null,
        forkedFromMessageId: row?.forked_from_message_id ?? null,
        forkedAt: row?.forked_at ?? null,
        forkMode: (row?.fork_mode as CoworkForkModeType | undefined) ?? CoworkForkMode.None,
        forkWorkspacePath: row?.fork_workspace_path ?? null,
        forkGitBranch: row?.fork_git_branch ?? null,
        forkGitBaseRef: row?.fork_git_base_ref ?? null,
      };
    } catch {
      return {
        parentSessionId: null,
        forkedFromMessageId: null,
        forkedAt: null,
        forkMode: CoworkForkMode.None,
        forkWorkspacePath: null,
        forkGitBranch: null,
        forkGitBaseRef: null,
      };
    }
  }

  forkSession(options: CoworkForkSessionOptions): CoworkSession {
    const source = this.getSession(options.sourceSessionId, 0);
    if (!source) {
      throw new Error(`Session ${options.sourceSessionId} not found`);
    }
    if (source.status === 'running') {
      throw new Error('Cannot fork a running session.');
    }

    const forkMode = options.forkMode ?? CoworkForkMode.Conversation;
    // 交接模式：历史与压缩摘要一律不带，只保留本方法末尾的胶囊复制（精华）。
    const capsuleOnly = forkMode === CoworkForkMode.CapsuleOnly;
    const id = uuidv4();
    const now = Date.now();
    // 交接模式（超限卡片「新建对话」）的标题走编号，别再拼「（续）」——
    // 连点两次就会长出「（续）（续）」，见 buildContinuationSessionTitle 的文件头。
    const title =
      options.title?.trim()
      || (capsuleOnly ? buildContinuationSessionTitle(source.title) : `${source.title} (分支)`);
    const cwd = options.cwdOverride ?? source.cwd;
    const forkedFromMessageId = options.forkedFromMessageId?.trim() || null;
    const forkBoundary = forkedFromMessageId
      ? this.getMessageForkBoundary(options.sourceSessionId, forkedFromMessageId)
      : null;
    const messageLimitSequence = forkBoundary?.sequence ?? null;

    if (forkedFromMessageId && (!forkBoundary || forkBoundary.sequence == null)) {
      throw new Error(`Message ${forkedFromMessageId} not found in session ${options.sourceSessionId}`);
    }

    // 交接模式下这两项都刻意不取：不取历史 → 新会话消息列表为空；
    // 不取 contextMessages → 不会在 getForkContextMessages 里回退继承源会话的
    // ForkCompactionSummary（那正是「传空数组」反而会带过来 40k 摘要的原因）。
    const sourceMessages = capsuleOnly
      ? []
      : this.getForkSourceMessages(
        options.sourceSessionId,
        messageLimitSequence,
        forkedFromMessageId,
      );
    const forkedMessageIds = new Map(sourceMessages.map(row => [row.id, uuidv4()]));
    const contextMessages = capsuleOnly
      ? []
      : this.getForkContextMessages(
        options.sourceSessionId,
        options.contextMessages ?? [],
        forkBoundary,
      );
    const insertSession = this.db.prepare(
      `
      INSERT INTO cowork_sessions (
        id, title, claude_session_id, status, cwd, system_prompt, model_override,
        execution_mode, active_skill_ids, agent_id, pinned, pin_order,
        parent_session_id, forked_from_message_id, forked_at, fork_mode,
        fork_workspace_path, fork_git_branch, fork_git_base_ref,
        owner_account_key, created_at, updated_at
      )
      VALUES (?, ?, NULL, 'idle', ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    );
    const insertMessage = this.db.prepare(
      `
      INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
    );

    this.writeSessionProjections([id], () => {
      insertSession.run(
        id,
        title,
        cwd,
        source.systemPrompt,
        source.modelOverride,
        source.executionMode,
        JSON.stringify(source.activeSkillIds),
        source.agentId,
        source.id,
        forkedFromMessageId,
        now,
        forkMode,
        options.workspacePath ?? null,
        options.gitBranch ?? null,
        options.gitBaseRef ?? null,
        this.getOwnerAccountKey(),
        now,
        now,
      );

      for (const contextMessage of contextMessages) {
        const content = contextMessage.content.trim();
        if (!content) continue;
        insertMessage.run(
          uuidv4(),
          id,
          'system',
          content,
          JSON.stringify({
            hidden: true,
            ...contextMessage.metadata,
            kind: contextMessage.metadata.kind ?? CoworkSystemMessageKind.ForkCompactionSummary,
          }),
          now,
          null,
        );
      }

      for (const row of sourceMessages) {
        insertMessage.run(
          forkedMessageIds.get(row.id) ?? uuidv4(),
          id,
          row.type,
          row.content,
          this.sanitizeForkMessageMetadata(row.type, row.metadata, forkedMessageIds),
          row.created_at,
          row.sequence,
        );
      }

      // 交接模式（capsuleOnly）要在源会话没压过时给胶囊补锚点，否则胶囊桥会被
      // lastCompactedAt 的前置条件挡掉，新会话什么都继承不到。见该方法说明。
      this.copyContinuityCapsuleToFork(options.sourceSessionId, id, now, { anchorBridge: capsuleOnly });
    });

    const forked = this.getSession(id);
    if (!forked) {
      throw new Error(`Forked session ${id} could not be loaded`);
    }
    return forked;
  }

  private getMessageForkBoundary(sessionId: string, messageId: string): CoworkForkBoundary | null {
    const row = this.db
      .prepare('SELECT sequence, created_at FROM cowork_messages WHERE session_id = ? AND id = ?')
      .get(sessionId, messageId) as { sequence?: number | null; created_at?: number } | undefined;
    if (!row || typeof row.created_at !== 'number') return null;
    return {
      sequence: row.sequence ?? null,
      createdAt: row.created_at,
    };
  }

  getMessageTimestamp(sessionId: string, messageId: string): number | null {
    return this.getMessageForkBoundary(sessionId, messageId)?.createdAt ?? null;
  }

  private shouldCopyForkContextMessage(
    message: CoworkForkContextMessage,
    forkBoundary: CoworkForkBoundary | null,
  ): boolean {
    if (!forkBoundary) return true;
    const checkpointCreatedAt = message.metadata.checkpointCreatedAt;
    return typeof checkpointCreatedAt === 'number' && checkpointCreatedAt <= forkBoundary.createdAt;
  }

  private getForkContextMessages(
    sourceSessionId: string,
    providedMessages: CoworkForkContextMessage[],
    forkBoundary: CoworkForkBoundary | null,
  ): CoworkForkContextMessage[] {
    const provided = providedMessages.find((message) => (
      message.content.trim() && this.shouldCopyForkContextMessage(message, forkBoundary)
    ));
    if (provided) return [provided];

    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM cowork_messages
      WHERE session_id = ? AND type = 'system'
      ORDER BY created_at DESC, ROWID DESC
    `,
      [sourceSessionId],
    );

    for (const row of rows) {
      if (!row.metadata || !row.content.trim()) continue;
      try {
        const metadata = JSON.parse(row.metadata) as CoworkMessageMetadata;
        if (metadata.kind !== CoworkSystemMessageKind.ForkCompactionSummary) continue;
        const inherited = { content: row.content, metadata };
        if (this.shouldCopyForkContextMessage(inherited, forkBoundary)) {
          return [inherited];
        }
      } catch {
        // Ignore malformed hidden context metadata and continue copying visible history.
      }
    }
    return [];
  }

  private getForkSourceMessages(
    sessionId: string,
    maxSequence: number | null,
    forkedFromMessageId: string | null,
  ): CoworkMessageRow[] {
    const where = maxSequence == null ? '' : 'AND sequence <= ?';
    const params: (string | number)[] = maxSequence == null ? [sessionId] : [sessionId, maxSequence];
    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM cowork_messages
      WHERE session_id = ? ${where}
      ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
    `,
      params,
    );

    return rows.filter((row) => this.shouldCopyForkMessage(row, forkedFromMessageId));
  }

  private shouldCopyForkMessage(row: CoworkMessageRow, forkedFromMessageId: string | null): boolean {
    if (!row.metadata) return true;
    try {
      const metadata = JSON.parse(row.metadata) as CoworkMessageMetadata;
      if (metadata.kind === CoworkSystemMessageKind.ForkCompactionSummary) {
        return false;
      }
      if (row.id === forkedFromMessageId && row.content.trim()) {
        if (row.type === 'assistant' && metadata.isStreaming === true) {
          console.warn(
            `[CoworkFork] preserving selected assistant message ${row.id} despite stale streaming metadata.`,
          );
        }
        return true;
      }
      return row.type !== 'assistant' || metadata.isStreaming !== true;
    } catch {
      return true;
    }
  }

  private sanitizeForkMessageMetadata(
    messageType: string,
    metadataJson: string | null,
    forkedMessageIds: Map<string, string>,
  ): string | null {
    if (!metadataJson) return null;
    try {
      const metadata = JSON.parse(metadataJson) as CoworkMessageMetadata;
      const sanitized: CoworkMessageMetadata = { ...metadata };
      const wasStreamingAssistant = messageType === 'assistant' && sanitized.isStreaming === true;
      delete sanitized.isStreaming;
      if (wasStreamingAssistant) sanitized.isFinal = true;
      delete sanitized.toolUseId;
      delete sanitized.mediaStatusDetails;
      delete sanitized.pendingApproval;
      delete sanitized.requestId;
      delete sanitized.runId;
      delete sanitized.turnToken;
      delete sanitized.openClawRunId;
      delete sanitized.openClawSessionKey;
      if (Array.isArray(sanitized.selectedTextSnippets)) {
        sanitized.selectedTextSnippets = sanitized.selectedTextSnippets.map(snippet => ({
          ...snippet,
          ...(snippet.sourceMessageId && (snippet.sourceType ?? snippet.sourceMessageType) === CoworkSelectedTextSource.AssistantMessage
            ? {
              sourceMessageId: forkedMessageIds.get(snippet.sourceMessageId) ?? snippet.sourceMessageId,
              sourceId: forkedMessageIds.get(snippet.sourceMessageId) ?? snippet.sourceId,
            }
            : {}),
        }));
      }
      return Object.keys(sanitized).length > 0 ? JSON.stringify(sanitized) : null;
    } catch {
      return null;
    }
  }

  updateSession(
    id: string,
    updates: Partial<
      Pick<
        CoworkSession,
        'title' | 'claudeSessionId' | 'status' | 'cwd' | 'systemPrompt' | 'modelOverride' | 'executionMode' | 'goal'
      >
    >,
    options: { touchUpdatedAt?: boolean } = {},
  ): void {
    const setClauses: string[] = [];
    const values: (string | number | null)[] = [];

    // updated_at drives session list ordering, so by default it only moves on
    // a real status transition (run start/finish). Runtime adapters re-assert
    // 'running' on every stream event; those no-op writes must not reorder.
    // Callers can still force or suppress the touch via options.
    let touchUpdatedAt = options.touchUpdatedAt;
    if (touchUpdatedAt === undefined && updates.status !== undefined) {
      const current = this.db
        .prepare('SELECT status FROM cowork_sessions WHERE id = ?')
        .get(id) as { status: string } | undefined;
      touchUpdatedAt = !current || current.status !== updates.status;
    }
    if (touchUpdatedAt) {
      setClauses.push('updated_at = ?');
      values.push(Date.now());
    }

    if (updates.title !== undefined) {
      setClauses.push('title = ?');
      values.push(updates.title);
    }
    if (updates.claudeSessionId !== undefined) {
      setClauses.push('claude_session_id = ?');
      values.push(updates.claudeSessionId);
    }
    if (updates.status !== undefined) {
      setClauses.push('status = ?');
      values.push(updates.status);
    }
    if (updates.cwd !== undefined) {
      setClauses.push('cwd = ?');
      values.push(updates.cwd);
    }
    if (updates.systemPrompt !== undefined) {
      setClauses.push('system_prompt = ?');
      values.push(updates.systemPrompt);
    }
    if (updates.modelOverride !== undefined) {
      setClauses.push('model_override = ?');
      values.push(updates.modelOverride);
    }
    if (updates.executionMode !== undefined) {
      setClauses.push('execution_mode = ?');
      values.push(updates.executionMode);
    }
    if (updates.goal !== undefined) {
      setClauses.push('goal_json = ?');
      values.push(this.serializeGoal(updates.goal));
    }

    if (setClauses.length === 0) return;

    values.push(id);
    this.writeSessionProjections([id], () => {
      this.db
        .prepare(
          `
        UPDATE cowork_sessions
        SET ${setClauses.join(', ')}
        WHERE id = ?
      `,
        )
        .run(...values);
    });
  }

  listSessionIdsByAgent(agentId: string): string[] {
    const rows = this.getAll<{ id: string }>(
      'SELECT id FROM cowork_sessions WHERE agent_id = ?',
      [agentId],
    );
    return rows.map(row => row.id);
  }

  private deleteSessionRows(ids: string[]): string[] {
    if (ids.length === 0) return [];
    this.sessionProjectionNotifications.capture(ids);
    const placeholders = ids.map(() => '?').join(',');
    const affectedArtifactRows = this.getAll<{ artifact_id: string }>(
      `SELECT DISTINCT artifact_id
       FROM library_artifact_sessions
       WHERE session_id IN (${placeholders})`,
      ids,
    );
    this.db.prepare(`DELETE FROM library_artifact_sessions WHERE session_id IN (${placeholders})`).run(...ids);
    this.db.prepare(`DELETE FROM cowork_session_capsules WHERE session_id IN (${placeholders})`).run(...ids);
    this.db.prepare(`DELETE FROM cowork_messages WHERE session_id IN (${placeholders})`).run(...ids);
    this.db.prepare(`DELETE FROM cowork_sessions WHERE id IN (${placeholders})`).run(...ids);
    const affectedArtifactIds = affectedArtifactRows.map(row => row.artifact_id);
    this.sessionProjectionNotifications.recordDeletion(ids, affectedArtifactIds);
    return affectedArtifactIds;
  }

  private deleteSessionsForAgent(agentId: string): string[] {
    const sessionIds = this.listSessionIdsByAgent(agentId);
    for (const sessionId of sessionIds) {
      this.markMemorySourcesInactiveBySession(sessionId);
    }
    this.deleteSessionRows(sessionIds);
    return sessionIds;
  }

  deleteSession(id: string): string[] {
    const affectedArtifactIds = this.runSessionTransaction(() => {
      this.markMemorySourcesInactiveBySession(id);
      return this.deleteSessionRows([id]);
    });
    this.markOrphanImplicitMemoriesStale();
    return affectedArtifactIds;
  }

  deleteSessions(ids: string[]): string[] {
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
    if (uniqueIds.length === 0) return [];

    const affectedArtifactIds = this.runSessionTransaction(() => {
      for (const id of uniqueIds) {
        this.markMemorySourcesInactiveBySession(id);
      }
      return this.deleteSessionRows(uniqueIds);
    });
    this.markOrphanImplicitMemoriesStale();
    return affectedArtifactIds;
  }

  /**
   * 清理孤儿会话：会话挂在一个已经不存在的数字员工上（删员工时漏掉，或者会话是在
   * 删除动作之后才建出来的）。这类会话在 UI 里没有归属、点进去也打不通模型 —— 引擎
   * 会回 `Session patch failed unexpectedly`（2026-09-21 实测）。删数字员工本来就该
   * 连带删掉它的会话（见 deleteAgent），这里把历史上漏掉的补齐。
   * 默认 agent（main）缺席时直接跳过：那是库还没播种完的中间态，不能拿它判定
   * 「agent 不存在」。
   */
  deleteOrphanAgentSessions(): string[] {
    const knownAgentIds = new Set(this.listAgents().map((agent) => agent.id));
    if (!knownAgentIds.has(AgentId.Main)) {
      // 连不可删除的默认 agent 都不在，说明 agents 表还没播种完 —— 这时候的
      // 「查不到」不能当成「agent 被删了」，否则会把用户数据误删。
      return [];
    }

    const rows = this.db
      .prepare(
        `
        SELECT id, agent_id
        FROM cowork_sessions
        WHERE agent_id IS NOT NULL AND TRIM(agent_id) <> ''
      `,
      )
      .all() as Array<{ id: string; agent_id: string }>;
    const orphanIds = rows
      .filter((row) => {
        const agentId = row.agent_id.trim();
        return agentId !== AgentId.Main && !knownAgentIds.has(agentId);
      })
      .map((row) => row.id);
    if (orphanIds.length === 0) return [];

    console.log(
      `[CoworkStore] removing ${orphanIds.length} orphan session(s) left behind by deleted agents`,
    );
    this.deleteSessions(orphanIds);
    return orphanIds;
  }

  setSessionPinned(id: string, pinned: boolean): number | null {
    if (!pinned) {
      this.db.prepare('UPDATE cowork_sessions SET pinned = 0, pin_order = NULL WHERE id = ?').run(id);
      return null;
    }

    const session = this.db
      .prepare('SELECT agent_id FROM cowork_sessions WHERE id = ?')
      .get(id) as { agent_id?: string | null } | undefined;
    if (!session) {
      return null;
    }

    const agentId = session.agent_id || 'main';
    const maxRow = this.db
      .prepare(
        `
        SELECT MAX(pin_order) as max_pin_order
        FROM cowork_sessions
        WHERE pinned = 1 AND COALESCE(NULLIF(TRIM(agent_id), ''), 'main') = ?
      `,
      )
      .get(agentId) as { max_pin_order?: number | null } | undefined;
    const pinOrder = (maxRow?.max_pin_order ?? 0) + 1;
    this.db
      .prepare('UPDATE cowork_sessions SET pinned = 1, pin_order = ? WHERE id = ?')
      .run(pinOrder, id);
    return pinOrder;
  }

  countSessions(agentId?: string): number {
    if (agentId) {
      const row = this.db
        .prepare(
          `SELECT COUNT(*) as count FROM cowork_sessions s
           WHERE COALESCE(NULLIF(TRIM(s.agent_id), ''), 'main') = ?
             AND ${VISIBLE_SESSION_PREDICATE}`,
        )
        .get(agentId) as { count: number } | undefined;
      return row?.count || 0;
    }
    const row = this.db
      .prepare(`SELECT COUNT(*) as count FROM cowork_sessions s WHERE ${VISIBLE_SESSION_PREDICATE}`)
      .get() as
      | { count: number }
      | undefined;
    return row?.count || 0;
  }

  /**
   * 列出面向用户的会话（默认隐藏物化子会话，见 VISIBLE_SESSION_PREDICATE）。
   *
   * `includeSubagentChildren` 只给 library 的历史回填用：那条路径要逐页遍历**全部**
   * 会话抽取产物入库，不是展示口径；若跟着过滤，子会话里的历史产物会漏回填
   * （实时索引走投影通知，不受影响，但升级/重建索引这条路径会漏）。
   */
  listSessions(
    limit = COWORK_SESSION_PAGE_SIZE,
    offset = 0,
    agentId?: string,
    options?: { includeSubagentChildren?: boolean },
  ): CoworkSessionSummary[] {
    let rows: CoworkSessionSummaryRow[];
    const summaryColumns = this.getSessionSummaryColumns();
    const visibility = options?.includeSubagentChildren ? '1=1' : VISIBLE_SESSION_PREDICATE;
    if (agentId) {
      rows = this.getAll<CoworkSessionSummaryRow>(
        `
        SELECT ${summaryColumns}
        FROM cowork_sessions s
        WHERE COALESCE(NULLIF(TRIM(s.agent_id), ''), 'main') = ?
          AND ${visibility}
        ORDER BY s.pinned DESC,
          CASE WHEN s.pinned = 1 THEN COALESCE(s.pin_order, s.updated_at, s.created_at) END ASC,
          CASE WHEN s.pinned = 0 THEN s.updated_at END DESC,
          s.updated_at DESC
        LIMIT ? OFFSET ?
      `,
        [agentId, limit, offset],
      );
    } else {
      rows = this.getAll<CoworkSessionSummaryRow>(
        `
        SELECT ${summaryColumns}
        FROM cowork_sessions s
        WHERE ${visibility}
        ORDER BY s.pinned DESC,
          CASE WHEN s.pinned = 1 THEN COALESCE(s.pin_order, s.updated_at, s.created_at) END ASC,
          CASE WHEN s.pinned = 0 THEN s.updated_at END DESC,
          s.updated_at DESC
        LIMIT ? OFFSET ?
      `,
        [limit, offset],
      );
    }

    return rows.map(row => this.mapSessionSummaryRow(row));
  }

  countSearchSessions(options: CoworkSessionSearchOptions): number {
    const query = options.query.trim();
    if (!query) return this.countSessions(options.agentId);

    const pattern = `%${this.escapeLikePattern(query)}%`;
    if (options.agentId) {
      const row = this.db
        .prepare(
          `
          SELECT COUNT(*) as count
          FROM cowork_sessions s
          WHERE s.title LIKE ? ESCAPE '\\'
            AND COALESCE(NULLIF(TRIM(s.agent_id), ''), 'main') = ?
            AND ${VISIBLE_SESSION_PREDICATE}
        `,
        )
        .get(pattern, options.agentId) as { count: number } | undefined;
      return row?.count || 0;
    }

    const row = this.db
      .prepare(
        `
        SELECT COUNT(*) as count
        FROM cowork_sessions s
        WHERE s.title LIKE ? ESCAPE '\\'
          AND ${VISIBLE_SESSION_PREDICATE}
      `,
      )
      .get(pattern) as { count: number } | undefined;
    return row?.count || 0;
  }

  searchSessions(options: CoworkSessionSearchOptions): CoworkSessionSummary[] {
    const query = options.query.trim();
    const limit = options.limit ?? COWORK_SESSION_PAGE_SIZE;
    const offset = options.offset ?? 0;
    if (!query) return this.listSessions(limit, offset, options.agentId);

    const pattern = `%${this.escapeLikePattern(query)}%`;
    let rows: CoworkSessionSummaryRow[];
    const summaryColumns = this.getSessionSummaryColumns();
    if (options.agentId) {
      rows = this.getAll<CoworkSessionSummaryRow>(
        `
        SELECT ${summaryColumns}
        FROM cowork_sessions s
        WHERE s.title LIKE ? ESCAPE '\\'
          AND COALESCE(NULLIF(TRIM(s.agent_id), ''), 'main') = ?
          AND ${VISIBLE_SESSION_PREDICATE}
        ORDER BY s.pinned DESC,
          CASE WHEN s.pinned = 1 THEN COALESCE(s.pin_order, s.updated_at, s.created_at) END ASC,
          CASE WHEN s.pinned = 0 THEN s.updated_at END DESC,
          s.updated_at DESC
        LIMIT ? OFFSET ?
      `,
        [pattern, options.agentId, limit, offset],
      );
    } else {
      rows = this.getAll<CoworkSessionSummaryRow>(
        `
        SELECT ${summaryColumns}
        FROM cowork_sessions s
        WHERE s.title LIKE ? ESCAPE '\\'
          AND ${VISIBLE_SESSION_PREDICATE}
        ORDER BY s.pinned DESC,
          CASE WHEN s.pinned = 1 THEN COALESCE(s.pin_order, s.updated_at, s.created_at) END ASC,
          CASE WHEN s.pinned = 0 THEN s.updated_at END DESC,
          s.updated_at DESC
        LIMIT ? OFFSET ?
      `,
        [pattern, limit, offset],
      );
    }

    return rows.map(row => this.mapSessionSummaryRow(row));
  }

  /**
   * Defensive recovery: an app force-closed during execution leaves sessions
   * flagged `running` forever, so normalize them to `idle` on startup.
   *
   * 重启对每个人都是不可见的：2026-09-21 一次应用重启吞掉了 `node convert.js`
   * 的结果，下一轮开场就是「先检查之前的转换是否真的生成了文件」—— 进程在
   * 运行中的轮下面死掉了，却没有任何东西告知它（或用户）。
   *
   * ⚠️ 本方法**只复位会话状态，不再自己补标记**（2026-12-02）。补标记统一交给
   * 紧随其后运行的 `markInterruptedTurns`（见 main.ts initApp）—— 那边按尾部
   * 形状判断、补的是带 errorKey 的可重试报错。此前这里抢先补一条只带
   * `kind: InterruptedTurn` 的中性告知，`markInterruptedTurns` 一看到「本轮已有
   * InterruptedTurn」就跳过（findInterruptedTurnAt 的排除项），于是硬杀场景
   * 永远只落一行灰字：会话标题旁没有红叉，输入框上方也没有 warning 组件。
   * 诊断包 b4a96931 同机现场「做说唱歌曲」界面上正是这行灰字「[任务被中断]…」。
   */
  resetRunningSessions(): number {
    const now = Date.now();
    const resetCount = this.runSessionTransaction(() => {
      const sessionIds = this.getAll<{ id: string }>(
        "SELECT id FROM cowork_sessions WHERE status = 'running'",
      ).map(row => row.id);
      this.sessionProjectionNotifications.capture(sessionIds);
      const result = this.db
        .prepare(
          `
        UPDATE cowork_sessions
        SET status = 'idle', updated_at = ?
        WHERE status = 'running'
      `,
        )
        .run(now);
      return result.changes;
    });
    return resetCount;
  }

  /**
   * 启动时给「被应用退出 / 重启打断、没出结果」的对话轮补一条**可重试**的错误
   * （2026-12-01 诊断包 4eab20b0「结合视频写朋友圈文案」，Win 测试机 1.2.1）。
   *
   * 与上面 resetRunningSessions 的分工：那个负责把 running 复位成 idle，并给
   * **状态仍是 running** 的会话补一条中性告知。它漏掉了本现场 —— 模型 18:26:37 刚
   * 发出第一个工具调用，18:26:40 用户退出应用；退出流程的 stopSession 把会话状态
   * 从 running 改成了 idle，于是那一轮一条标记都没补。渲染层 turn 头的判据是
   * 「不在流式 且 耗时 > 0 → 已完成」，界面写着「已完成 · 4m 27s」，而模型全程只调了
   * 一次、一个字正文都没出。用户原话「任务没产出就完成了？」
   *
   * 这里按**形状**找，不看会话状态（状态是 running 还是 idle，与这一轮有没有跑完无关）。
   * 补的那条带 errorKey —— 这是和旧中性告知的本质区别：旧形态只有
   * `kind: InterruptedTurn`，不 error-bearing、渲染层也没有任何分支认它，落了库界面上
   * 也只是一行灰字。带上 TurnInterruptedByAppRestart 之后：错误条点亮、「重试」按钮
   * 出现（重发上一条用户消息，与手动点重试同一条链路）、turn 头改写成「执行失败 · Xs」。
   * 这一轮**没有任何东西会替用户补跑**（manuallyStoppedSessions 等全是进程内存，重启
   * 即空），重试是唯一出路，所以必须给出入口。
   *
   * 被打断的三种尾部形态：
   *   A. tool_use 结尾 —— 进程死在工具还在跑的时候；
   *   B. thinking 结尾且这段思考已收尾 —— 模型卡在「想好了要干什么」与「真的去干」
   *      之间（本案 18:24:48 → 18:26:37 那一分半，若退出再早几秒就是这个形状）；
   *   C. user 结尾且带 `cutOffByAppQuit`（2026-12-03 诊断包 26081fbc）—— 模型请求发出去后
   *      一个字都没回来，进程就被退出打断了。前两种靠形状认；这一种形状上与「刚发出去、
   *      还没开始跑」没有区别，所以由退出流程当场在 user 消息上落标记（适配器的
   *      markTurnCutOffByAppQuit），这里只认标记。
   *
   * 排除面，每一项对应一种「尾部没有正文、但不该报错」的形态：
   *   - 本轮带 `stoppedByUser`：用户亲手点停止 —— 是用户的本意，不是故障；
   *   - 本轮已有 error-bearing 消息（isError / error / errorKey）：早已以失败收场并落过
   *     报错，再补一条就是同一件事报两遍；
   *   - 尾部是正常收尾：最后一条是有正文的 assistant、或 system、或 tool_result；
   *   - 定时任务会话（scheduled_task_id 非空）：各有各的终态对账
   *     （reconcileUnsurfacedInterruptedCronRun / surfaceDroppedCronRunNotice）。
   *
   * 幂等：补的那条自己是 error-bearing，下次启动命中第二个排除项，不会重复补。
   *
   * **不自动重试**（2026-12-01 用户拍板：走现成的 warning 组件 + 里面的「重试」按钮，
   * 由用户点）。这一条补下去之后，输入框上方的 CoworkModelErrorNotice 因 activeError
   * 非空自动出现，按钮走 handleRetryActiveError —— 重发上一条用户消息，与其它失败轮
   * 同一条链路，渲染层一行不用改。不自动重发的原因：退出应用不记录意图，分不清
   * 「被动被打断」与「发现任务写错了主动放弃」—— 后者自动重跑等于违背用户意愿，
   * 还白白消耗额度。
   *
   * 返回补标的会话 id（调用方打日志用）。
   */
  markInterruptedTurns(): string[] {
    const hits: string[] = [];
    const sessions = this.getAll<{ id: string }>(
      `
      SELECT s.id FROM cowork_sessions s
      WHERE COALESCE(TRIM(s.scheduled_task_id), '') = ''
        AND EXISTS (
          SELECT 1 FROM cowork_messages m
          WHERE m.session_id = s.id
          ORDER BY COALESCE(m.sequence, m.created_at) DESC, m.created_at DESC, m.ROWID DESC
          LIMIT 1
        )
        AND (
          (
            SELECT m.type FROM cowork_messages m
            WHERE m.session_id = s.id
            ORDER BY COALESCE(m.sequence, m.created_at) DESC, m.created_at DESC, m.ROWID DESC
            LIMIT 1
          ) IN ('tool_use', 'assistant', 'system')
          OR EXISTS (
            SELECT 1 FROM cowork_messages m
            WHERE m.session_id = s.id AND m.type = 'user'
              AND m.metadata LIKE '%"cutOffByAppQuit":true%'
          )
        )
      `,
    );
    for (const { id: sessionId } of sessions) {
      // 尾部窗口：一轮里工具调用可能有几十个，取大一些以免轮起点落在窗口外。
      const tail = this.getRecentSessionMessages(sessionId, 400);
      const found = this.findInterruptedTurn(tail);
      if (!found) continue;
      if (found.legacyNoticeId) {
        // 存量升级（2026-12-02）：这条轮在旧版本里被 resetRunningSessions 抢先补过一条
        // **只带 kind 的中性灰字**，界面上一行灰字、没有报错条也没有重试入口。灰字本身
        // 就是「这一轮被打断」的记录，所以原地改成报错条，而不是再补一条 —— 否则同一轮
        // 会出现两句提示。时间戳不动（它当初就是按被打断那一刻落的）。
        this.updateMessage(sessionId, found.legacyNoticeId, {
          content: t('coworkErrorTurnInterruptedByAppRestart'),
          metadata: {
            kind: CoworkSystemMessageKind.InterruptedTurn,
            isError: true,
            error: t('coworkErrorTurnInterruptedByAppRestart'),
            errorKey: CoworkErrorI18nKey.TurnInterruptedByAppRestart,
          },
        });
      } else {
        this.addMessage(sessionId, {
          type: 'system',
          content: t('coworkErrorTurnInterruptedByAppRestart'),
          metadata: {
            kind: CoworkSystemMessageKind.InterruptedTurn,
            isError: true,
            error: t('coworkErrorTurnInterruptedByAppRestart'),
            errorKey: CoworkErrorI18nKey.TurnInterruptedByAppRestart,
          },
        // 时间戳回填为**被打断那一刻**，而不是现在。turn 头的耗时 = user 消息 → 本轮最后
        // 一条消息：用现在的时刻会把停机时间整个算进去 —— 用户第二天才开机就会看到
        // 「执行失败 · 16h」，而那一轮其实只跑了 4m 27s。
        }, found.interruptedAt);
      }
      // 会话标成 error：左侧列表的红叉只认会话状态，与其它失败轮同一个样子。
      // 不带 touchUpdatedAt —— 侧边栏排序不动。
      this.updateSession(sessionId, { status: 'error' }, { touchUpdatedAt: false });
      hits.push(sessionId);
    }
    return hits;
  }

  /**
   * 这段会话尾部是不是「一轮被应用打断、没出结果」的形状（判据与排除面见
   * markInterruptedTurns）。纯函数，只读 tail，不落库。
   *
   * 两种命中形态：
   *  - 新补标：尾部是 tool_use 或已收尾的 thinking → `interruptedAt` 为被打断的时刻
   *    （供补标回填，不含停机时间）；
   *  - 存量升级（2026-12-02）：尾部是旧版落的**只带 kind 的中性灰字**，它前面紧邻的才是
   *    被打断的形状 → `legacyNoticeId` 指向那条灰字，由调用方原地改成报错条。
   *    灰字若已带 error / errorKey（即升级过），落入排除项，不会重复命中。
   */
  private findInterruptedTurn(
    tail: readonly CoworkMessage[],
  ): { interruptedAt: number; legacyNoticeId?: string } | null {
    const last = tail[tail.length - 1];
    if (!last) return null;

    // 本轮 = 最后一条 user 消息之后。找不到 user（窗口里全是 assistant）按整段算。
    const turnStart = this.lastIndexOfUser(tail);

    let legacyNoticeId: string | undefined;
    let interruptedAt = last.timestamp;

    if (isLegacyInterruptedNotice(last)) {
      // 灰字必须紧跟在被打断的形状后面。中间隔着正文 / 工具结果 / 报错的，说明那一轮
      // 后来又推进过（或早已以别的方式收场），不属于「只落了灰字」的存量。
      const before = tail[tail.length - 2];
      if (!before || !isInterruptedShape(before)) return null;
      legacyNoticeId = last.id;
      interruptedAt = before.timestamp;
    } else if (!isInterruptedShape(last)) {
      // 形态 C（2026-12-03 诊断包 26081fbc）：尾部就是本轮的 user 消息 —— 模型请求发出去后
      // 一个字都没回来，进程就被退出打断了。靠退出流程当场落在 user 消息上的
      // cutOffByAppQuit 认，不靠形状。没有这个标记的 user 尾部一律不动：那可能只是
      // 「刚发出去、还没开始跑」，不是被打断。
      if (last.type !== 'user' || last.metadata?.cutOffByAppQuit !== true) return null;
      // 形态 C 的定义就是「user 之后一条消息都没有」，尾部是 user 时这一条自然成立。
      // 被打断的时刻取退出流程当场记下的 cutOffAt；没有就退回 user 消息的时间戳。
      const cutOffAt = last.metadata?.cutOffAt;
      interruptedAt = typeof cutOffAt === 'number' && Number.isFinite(cutOffAt) && cutOffAt >= last.timestamp
        ? cutOffAt
        : last.timestamp;
    }

    // 排除面扫的是「灰字之前」的本轮消息：灰字自己只有 kind、没有别的，不必扫；
    // 真正要看的是它前面有没有 stoppedByUser / 已落的报错 / 旧的 InterruptedTurn。
    const scanEnd = legacyNoticeId ? tail.length - 1 : tail.length;
    for (let index = turnStart + 1; index < scanEnd; index += 1) {
      const metadata = tail[index].metadata;
      // 用户亲手停的：不是故障。
      if (metadata?.stoppedByUser === true) return null;
      // 已经收过尾（落过报错 / 已经补过）：不重复。
      if (metadata?.isError === true) return null;
      if (typeof metadata?.error === 'string' && metadata.error.trim() !== '') return null;
      if (typeof metadata?.errorKey === 'string' && metadata.errorKey.trim() !== '') return null;
      if (metadata?.kind === CoworkSystemMessageKind.InterruptedTurn) return null;
    }
    return legacyNoticeId ? { interruptedAt, legacyNoticeId } : { interruptedAt };
  }

  private lastIndexOfUser(tail: readonly CoworkMessage[]): number {
    for (let index = tail.length - 2; index >= 0; index -= 1) {
      if (tail[index].type === 'user') return index;
    }
    return -1;
  }

  listRecentCwds(limit: number = 8): string[] {
    interface CwdRow {
      cwd: string;
      updated_at: number;
    }

    const rows = this.getAll<CwdRow>(
      `
      SELECT cwd, updated_at
      FROM cowork_sessions
      WHERE cwd IS NOT NULL AND TRIM(cwd) != ''
      ORDER BY updated_at DESC
      LIMIT ?
    `,
      [Math.max(limit * 8, limit)],
    );

    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const normalized = normalizeRecentWorkspacePath(row.cwd);
      if (!normalized || seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      deduped.push(normalized);
      if (deduped.length >= limit) {
        break;
      }
    }

    return deduped;
  }

  /**
   * 主 agent 的「上次工作目录」（2026-11-28 用户拍板）：最近有动静的主 agent 对话的 cwd。
   *
   * 主 agent 没有设置默认目录的入口，所以新建对话的默认目录就是上次用的那个。
   *
   * 为什么按 updated_at 而不是 created_at：用户可能一直在用好几天前建的旧对话，按创建
   * 时间取会落到另一个更新建、却没在用的对话上。updated_at 只在一轮对话真实开始/结束
   * （状态变化）时刷新（见 updateSession），点开看一眼、重命名、改目录都不动它 —— 所以
   * 「最近有动静」=「最近真的在里面发过消息」。
   *
   * 只算主 agent 的顶层对话：数字员工、子任务会话（物化子会话）、定时任务的会话都不算，
   * 它们的目录不代表用户在主对话里选过的。
   *
   * ⚠️ 不能直接复用 listRecentCwds：它不分 agent、不分顶层/子任务，也没有「最近」的概念
   * （按目录去重后是一组最近用过的目录），取它的第一项会混进子任务和定时任务的目录。
   *
   * ⚠️ 顶层判定是「且」：parent_session_id 为空 **且** 不是 fork 出来的分支。别照抄
   * VISIBLE_SESSION_PREDICATE —— 那个是「或」（子会话只要 fork_mode 是默认值就满足），
   * 用在这里会把子任务的目录当成主 agent 的上次工作目录。
   */
  getMainAgentLastWorkingDirectory(): string {
    const row = this.getOne<{ cwd: string }>(
      `SELECT s.cwd
       FROM cowork_sessions s
       WHERE (s.agent_id = ? OR s.agent_id IS NULL OR TRIM(s.agent_id) = '')
         AND s.cwd IS NOT NULL AND TRIM(s.cwd) != ''
         AND s.parent_session_id IS NULL
         AND COALESCE(s.fork_mode, 'none') = 'none'
         AND s.scheduled_task_id IS NULL
       ORDER BY s.updated_at DESC
       LIMIT 1`,
      [AgentId.Main],
    );
    return row?.cwd?.trim() || '';
  }

  countSessionMessages(sessionId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) as count FROM cowork_messages WHERE session_id = ?')
      .get(sessionId) as { count: number } | undefined;
    return row?.count || 0;
  }

  getPagedSessionMessages(sessionId: string, limit: number, offset: number): CoworkMessage[] {
    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM (
        SELECT id, type, content, metadata, created_at, sequence, ROWID as rowid_
        FROM cowork_messages
        WHERE session_id = ?
        ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
        LIMIT ? OFFSET ?
      )
      ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, rowid_ ASC
    `,
      [sessionId, limit, offset],
    );

    return rows.map(row => ({
      id: row.id,
      type: row.type as CoworkMessageType,
      content: row.content,
      timestamp: row.created_at,
      metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
    }));
  }

  /**
   * Read a bounded conversation tail independently from the renderer's mixed-message page.
   * Channel history reconciliation uses this to compare the same-sized user/assistant window
   * returned by the gateway without loading an unbounded transcript into memory.
   */
  getRecentConversationMessages(sessionId: string, limit: number): CoworkMessage[] {
    if (!Number.isFinite(limit) || limit <= 0) return [];
    const boundedLimit = Math.floor(limit);

    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM (
        SELECT id, type, content, metadata, created_at, sequence, ROWID as rowid_
        FROM cowork_messages
        WHERE session_id = ? AND type IN ('user', 'assistant')
        ORDER BY COALESCE(sequence, created_at) DESC, created_at DESC, ROWID DESC
        LIMIT ?
      )
      ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, rowid_ ASC
    `,
      [sessionId, boundedLimit],
    );

    return this.mapConversationMessageRows(sessionId, rows);
  }

  /**
   * Read the tail of a session **including** non-conversation rows (`system`),
   * which `getRecentConversationMessages` deliberately filters out because it
   * exists to be diffed against the gateway's user/assistant window.
   *
   * Callers that ask "is the last thing in this session already X" need this
   * one: an error message dedupe built on the filtered reader can never see the
   * `system` row it is supposed to match, so `last.type === 'system'` is never
   * true and the guard silently never fires (2026-09-27: one cron failure landed
   * two identical「模型请求失败」system rows 8ms apart, seq 25 and 26).
   */
  getRecentSessionMessages(sessionId: string, limit: number): CoworkMessage[] {
    if (!Number.isFinite(limit) || limit <= 0) return [];
    const boundedLimit = Math.floor(limit);

    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM (
        SELECT id, type, content, metadata, created_at, sequence, ROWID as rowid_
        FROM cowork_messages
        WHERE session_id = ?
        ORDER BY COALESCE(sequence, created_at) DESC, created_at DESC, ROWID DESC
        LIMIT ?
      )
      ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, rowid_ ASC
    `,
      [sessionId, boundedLimit],
    );

    return this.mapConversationMessageRows(sessionId, rows);
  }

  /**
   * Read the complete user/assistant transcript for a rare reconciliation fallback.
   * Routine polling must use getRecentConversationMessages() to keep reads bounded.
   */
  getAllConversationMessages(sessionId: string): CoworkMessage[] {
    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM cowork_messages
      WHERE session_id = ? AND type IN ('user', 'assistant')
      ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
    `,
      [sessionId],
    );

    return this.mapConversationMessageRows(sessionId, rows);
  }

  /**
   * 底层 SQLite 句柄的只读风格暴露（消费方拿到的是同一个连接，但约定只许写
   * 自家域的 kv 行）。2026-11-07「照杀但补记录」：丢终态 cron run 的运行历史
   * 台账（src/scheduledTask/droppedRunLedger.ts）由 adapter 在落兜底消息的
   * 同一现场写 kv —— adapter 手里只有 CoworkStore，没有 SqliteStore。先例：
   * SqliteStore.getDatabase（同一约定）。别把它当通用后门：业务数据一律走
   * 本类自己的方法。
   */
  getDatabase(): Database.Database {
    return this.db;
  }

  /**
   * [2026-11-07] 在 [fromMs, toMs] 窗口内找该会话最早一条带 cron run sessionKey
   * 的消息，返回那个 key（`cron:<jobId>:run:<runId>` 形态）。
   *
   * 用途：run 丢终态（surfaceDroppedCronRunNotice）时反查这一轮属于哪个
   * job/run —— run 起飞那一刻 surfaceCronRunTaskMessage 会把带该 key 的唤醒
   * user 消息写进会话，所以窗口从 startedAtMs 稍向前、向后各放宽一点即可取到。
   * 全量读走与 BUG-007 probe 同一条链（getAllConversationMessages），代价
   * 相同：只在丢终态兜底现场调用（每个会话至多一次），不在轮询里跑。
   */
  getCronRunKeyFromSessionWindow(sessionId: string, fromMs: number, toMs: number): string | null {
    if (!sessionId || !Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) {
      return null;
    }
    const hit = this.scanCronRunKey(
      sessionId,
      message => message.timestamp >= fromMs && message.timestamp <= toMs,
      'earliest',
    );
    return hit?.runKey ?? null;
  }

  /**
   * [2026-11-07] 不给时间窗口时，从会话**尾部**倒着找最后一条带 cron run
   * sessionKey 的消息，连它的时间戳一起返回（`cron:<jobId>:run:<runId>` 与
   * 落库时刻）。
   *
   * 补的是 surfaceDroppedCronRunNotice 里 `startedAtMs === undefined` 那条路：
   * 进程重启把 cronRunsInFlight（内存 Map）清空了，追踪标记连同起跑时刻一起丢，
   * 没有窗口可查 —— 可会话尾部的唤醒消息还在（run 起飞那刻写进去的），它的时间
   * 戳就是这一轮的起跑时刻。1106 现场（会话 0c3b20f5 / job 17176f23）走的就是
   * 这条路：因为查不到窗口，兜底消息不带 cronJobId、kv 台账也没写，运行历史里
   * 那轮凭空缺一格。
   *
   * 为什么取**最后一条**而不是最早一条：重启场景下这一轮是会话里最新的那轮，
   * 它后面不会再有别轮的唤醒消息（有的话说明又有新轮起飞，那条更新、更该归它）。
   * 全量读的代价与上一条相同（丢终态兜底现场，每会话至多一次）。
   */
  getLatestCronRunFromSessionTail(
    sessionId: string,
  ): { runKey: string; timestamp: number } | null {
    if (!sessionId) return null;
    return this.scanCronRunKey(sessionId, () => true, 'latest');
  }

  /**
   * [2026-11-09] 重启后丢播报对账（adapter reconcileUnsurfacedInterruptedCronRun）
   * 的判据用：取该会话中时间戳 >= fromMs 的全部消息（转录顺序）—— 从该轮唤醒
   * 消息起看后面有没有已落的错误条 / assistant 正文，有则说明播报其实没丢（或
   * run 被杀前已吐过字，CronRunNoResult 那句「没有任何结果」会成谎话）。
   *
   * 全量读走与 scanCronRunKey 同一条链（getAllConversationMessages），代价相同：
   * 只在对账现场调用（每会话每轮至多一次），不在轮询里跑。读失败返回 null，
   * 调用方按「查不到 = 不补」处理（宁缺勿错）。
   */
  getSessionMessagesFrom(sessionId: string, fromMs: number): CoworkMessage[] | null {
    if (!sessionId || !Number.isFinite(fromMs)) return null;
    try {
      // ⚠️ **必须包含 `system` 行**（2026-11-11 修）。旧实现走
      // getAllConversationMessages()，其 SQL 是 `type IN ('user','assistant')`
      // —— 错误条恰恰是 system，被过滤得干干净净，reconcile 闸⑤的 hasErrorNotice
      // 恒 false、闸门静默失效（与 getRecentSessionMessages 注释里 2026-09-27 那条
      // 同款坑，同一个读取器又踩了一次）。2026-11-11 现场（[定时] 会议准备，
      // job 3660a796）：退出应用打断 cron run，09:54:46 的 cron 终态事件正常
      // 送达并落了 CronRunInterruptedByRestart 系统条，13 秒后 reconcile 看不见
      // 它，又补了一条 CronRunNoResult —— 同一次失败在会话里报了两遍。
      // 时间下界顺带下沉到 SQL（等价，只读该轮之后的窗口）。
      const rows = this.getAll<CoworkMessageRow>(
        `
        SELECT id, type, content, metadata, created_at, sequence
        FROM cowork_messages
        WHERE session_id = ? AND created_at >= ?
        ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
      `,
        [sessionId, fromMs],
      );
      return this.mapConversationMessageRows(sessionId, rows);
    } catch {
      return null;
    }
  }

  /** user/assistant 转录里按 `accept` 过滤、按 `order` 取第一条命中 cron run
   *  sessionKey 的消息。两条反查共用这一段（读库、容错、metadata 形态判断）。 */
  private scanCronRunKey(
    sessionId: string,
    accept: (message: CoworkMessage) => boolean,
    order: 'earliest' | 'latest',
  ): { runKey: string; timestamp: number } | null {
    let messages;
    try {
      messages = this.getAllConversationMessages(sessionId);
    } catch {
      return null;
    }
    if (!Array.isArray(messages)) return null;
    const indices = order === 'earliest'
      ? messages.map((_, index) => index)
      : messages.map((_, index) => index).reverse();
    for (const index of indices) {
      const message = messages[index];
      if (!message || !accept(message)) continue;
      const key = (message.metadata as Record<string, unknown> | undefined)?.openclawCronRunSessionKey;
      if (typeof key === 'string' && key.trim()) {
        return { runKey: key.trim(), timestamp: message.timestamp };
      }
    }
    return null;
  }

  getSessionMessageRailIndex(sessionId: string): CoworkMessageRailIndexItem[] {
    const rows = this.getAll<{
      id: string;
      type: string;
      preview_content: string;
      content_len: number;
      metadata: string | null;
      created_at: number;
      sequence: number | null;
      message_offset: number;
      is_visible: number;
    }>(
      `
      SELECT id, type, preview_content, content_len, metadata, created_at, sequence, message_offset
      FROM (
        SELECT
          id,
          type,
          substr(content, 1, 2000) as preview_content,
          length(content) as content_len,
          metadata,
          created_at,
          sequence,
          ROW_NUMBER() OVER (
            ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
          ) - 1 as message_offset,
          CASE
            WHEN type IN ('user', 'assistant') AND TRIM(content) <> '' THEN 1
            ELSE 0
          END as is_visible
        FROM cowork_messages
        WHERE session_id = ?
      )
      WHERE is_visible = 1
      ORDER BY message_offset ASC
    `,
      [sessionId],
    );

    const visibleRows = rows.filter((row) => {
      if (row.type !== 'assistant' || !row.metadata) return true;
      try {
        const metadata = JSON.parse(row.metadata) as CoworkMessageMetadata;
        return metadata.isThinking !== true;
      } catch {
        return true;
      }
    });

    return visibleRows.map((row, index) => ({
      messageId: row.id,
      type: row.type as 'user' | 'assistant',
      sequence: row.sequence,
      messageOffset: row.message_offset,
      timestamp: row.created_at,
      preview: getCoworkRailPreview(
        row.preview_content,
        row.type === 'user' ? `Turn ${index + 1}` : 'KoniKoni',
        COWORK_RAIL_TOOLTIP_PREVIEW_MAX_LENGTH,
      ),
      contentLen: row.content_len,
    }));
  }

  private getSessionMessages(sessionId: string): CoworkMessage[] {
    const rows = this.getAll<CoworkMessageRow>(
      `
      SELECT id, type, content, metadata, created_at, sequence
      FROM cowork_messages
      WHERE session_id = ?
      ORDER BY
        COALESCE(sequence, created_at) ASC,
        created_at ASC,
        ROWID ASC
    `,
      [sessionId],
    );

    return rows.map(row => {
      let metadata: Record<string, unknown> | undefined;
      if (row.metadata) {
        try {
          metadata = JSON.parse(row.metadata);
        } catch {
          console.warn(
            `[CoworkStore] corrupt metadata detected for message ${row.id} in session ${sessionId}, discarding metadata`,
          );
          metadata = undefined;
        }
      }
      const isErrorLikeMessage = row.type === 'system'
        || metadata?.isError === true
        || typeof metadata?.error === 'string';
      const content = isErrorLikeMessage
        ? sanitizeUserVisibleBrandText(row.content)
        : row.content;
      if (metadata && typeof metadata.error === 'string') {
        metadata = {
          ...metadata,
          error: sanitizeUserVisibleBrandText(metadata.error),
        };
      }
      return {
        id: row.id,
        type: row.type as CoworkMessageType,
        content,
        timestamp: row.created_at,
        metadata,
      };
    });
  }

  addMessage(sessionId: string, message: Omit<CoworkMessage, 'id' | 'timestamp'>, timestamp?: number): CoworkMessage {
    const id = uuidv4();
    const now = timestamp ?? Date.now();

    const seqRow = this.db
      .prepare(
        'SELECT COALESCE(MAX(sequence), 0) + 1 as next_seq FROM cowork_messages WHERE session_id = ?',
      )
      .get(sessionId) as { next_seq: number } | undefined;
    const sequence = seqRow?.next_seq ?? 1;

    this.writeSessionProjections([sessionId], () => {
      this.db
        .prepare(
          `
        INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          id,
          sessionId,
          message.type,
          message.content,
          message.metadata ? stringifyCoworkMetadataForStorage(message.metadata) : null,
          now,
          sequence,
        );

      // updated_at drives session list ordering: only user messages may move it,
      // otherwise concurrent streaming runs keep reordering the list.
      if (message.type === 'user') {
        this.db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(now, sessionId);
      }
    });

    return {
      id,
      type: message.type,
      content: message.content,
      timestamp: now,
      metadata: message.metadata,
    };
  }

  /**
   * Insert a message before an existing message (by shifting sequences).
   * Used for channel-originated sessions where user messages need to appear
   * before assistant messages that were created during streaming.
   */
  insertMessageBeforeId(
    sessionId: string,
    beforeMessageId: string,
    message: Omit<CoworkMessage, 'id' | 'timestamp'>,
    timestamp?: number,
  ): CoworkMessage {
    const id = uuidv4();
    // created_at 与 updated_at 同用传入的时刻，与 addMessage 的既有语义保持一致：
    // user 消息的时间戳本来就被允许回退（见 coworkStore.test 的 backward user times）。
    const now = timestamp ?? Date.now();

    // Get the target message's sequence
    const targetRow = this.db
      .prepare('SELECT sequence FROM cowork_messages WHERE id = ? AND session_id = ?')
      .get(beforeMessageId, sessionId) as { sequence: number } | undefined;
    const targetSequence = targetRow?.sequence;

    if (targetSequence === undefined) {
      // Fallback to normal append if the target message is not found
      return this.addMessage(sessionId, message, timestamp);
    }

    this.writeSessionProjections([sessionId], () => {
      // Shift all messages with sequence >= target up by 1
      this.db
        .prepare(
          'UPDATE cowork_messages SET sequence = sequence + 1 WHERE session_id = ? AND sequence >= ?',
        )
        .run(sessionId, targetSequence);

      // Insert at the target's original sequence
      this.db
        .prepare(
          `
        INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          id,
          sessionId,
          message.type,
          message.content,
          message.metadata ? stringifyCoworkMetadataForStorage(message.metadata) : null,
          now,
          targetSequence,
        );

      if (message.type === 'user') {
        this.db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(now, sessionId);
      }
    });

    return {
      id,
      type: message.type,
      content: message.content,
      timestamp: now,
      metadata: message.metadata,
    };
  }

  /**
   * Delete a message from a session.
   * Used by reconciliation to remove duplicate or spurious messages.
   */
  deleteMessage(sessionId: string, messageId: string): boolean {
    const result = this.db
      .prepare('DELETE FROM cowork_messages WHERE id = ? AND session_id = ?')
      .run(messageId, sessionId);
    return result.changes > 0;
  }

  /**
   * Replace all user/assistant messages in a session with the given list.
   * Tool messages (tool_use, tool_result, system) are preserved in their existing positions.
   * Used by history reconciliation to align local state with the authoritative gateway history.
   */
  replaceConversationMessages(
    sessionId: string,
    authoritative: CoworkConversationReplacementEntry[],
  ): void {
    const now = Date.now();

    this.writeSessionProjections([sessionId], () => {
      const existingRows = this.db
        .prepare(
          `
          SELECT id, type, content, created_at, metadata
          FROM cowork_messages
          WHERE session_id = ? AND type IN ('user', 'assistant')
          ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
        `,
        )
        .all(sessionId) as Array<{
          id: string;
          type: 'user' | 'assistant';
          content: string;
          created_at: number;
          metadata: string | null;
        }>;
      const existingTimestamps = new Map<string, number[]>();
      for (const row of existingRows) {
        const timestamp = normalizeMessageTimestamp(Number(row.created_at));
        if (timestamp == null) continue;
        const key = `${row.type}\x1f${row.content}`;
        const timestamps = existingTimestamps.get(key) ?? [];
        timestamps.push(timestamp);
        existingTimestamps.set(key, timestamps);
      }

      // 与 existingTimestamps / existingModels 完全同构的第三条索引：本地原有的 **id**。
      // 重插时优先复用它，而不是无脑 uuidv4()。
      //
      // 为什么必须保住 id（2026-11-13 钉钉私聊 0007ba52 实证）：产物的 id 是
      // `artifact-local-service-${messageId}-${index}` —— **messageId 一漂移，artifact
      // id 就变**，而渲染层的归属闸门是 `turnMessageIds.has(a.messageId)`。full replace
      // 把每条 user/assistant 全换新 uuid（本地 25 条被削到 20 条那一次），旧消息身上
      // 的产物就再也挂不到任何 turn 上，卡片整片消失（用户报的「之前产出的本地文件
      // 结果不显示了」）。同一条内容重插后沿用旧 id，这条链自然稳定。
      //
      // 队列语义与 existingTimestamps 一致（同一个 SQL、同一个顺序、shift() 消费），
      // 所以重复内容的多条消息逐条对位、不会串号；preservedRows（tool_use/tool_result/
      // system）的 id 不在这个索引里，天然不会撞。
      const existingIds = new Map<string, string[]>();
      for (const row of existingRows) {
        if (!row.id) continue;
        const key = `${row.type}\x1f${row.content}`;
        const ids = existingIds.get(key) ?? [];
        ids.push(row.id);
        existingIds.set(key, ids);
      }

      // 与 existingTimestamps 完全对称的第二条索引：本地原有的**真 model**。
      // 重插时用它回填（见 readReusableLocalModel 的注释 —— 不回填的话消息底下的
      // 模型名位置会空）。只收「能当模型名用」的值，记账标记与脏值在这里就被滤掉，
      // 所以回填出去的必然是干净的。顺序与 existingTimestamps 一致（同一个 SQL 的
      // 同一个顺序），shift() 取的就是同一条本地消息。
      const existingModels = new Map<string, string[]>();
      for (const row of existingRows) {
        const model = readReusableLocalModel(row.metadata);
        if (!model) continue;
        const key = `${row.type}\x1f${row.content}`;
        const models = existingModels.get(key) ?? [];
        models.push(model);
        existingModels.set(key, models);
      }

      // 第二级兜底：**同一轮 run 的模型**。
      // 为什么非有这一级不可（2026-09-28 实测 [定时] 27822e75 会话 fb46ff88）：
      // 引擎 chat.history 里一轮 run 只有**最终产出**那条 assistant 带真 model，
      // 中间过程行（「已获取素材。现在抓取候选条目详情…」这类）在引擎侧就是记账行 ——
      // 上面那条按内容精确匹配的索引对它们永远命不中，回填不出来，用户看到的就是
      // **过程消息底下模型名空白**（他截图里那条 13:25 正是这一类）。
      // 同一个 run 必然同一个模型，所以取该 run 里出现过的那个真 model 兜给本 run 全部消息。
      // 只在精确匹配没命中时才用它（见下面回填处的两级优先）；普通会话没有 run key，
      // 这一级自然不生效，不会把不相干的模型串到别的会话去。
      const existingModelsByRunKey = new Map<string, string>();
      for (const row of existingRows) {
        const model = readReusableLocalModel(row.metadata);
        if (!model) continue;
        const runKey = readCronRunSessionKey(row.metadata);
        if (runKey && !existingModelsByRunKey.has(runKey)) {
          existingModelsByRunKey.set(runKey, model);
        }
      }

      // 保留消息（tool_use / tool_result / system）的现有号与时间 —— 重排的输入之一。
      // 必须在 DELETE 之前取：下面要把它们和新条目**一起**按 created_at 重发号。
      //
      // 为什么非带上它们不可（2026-10-12 实机取证：[钉钉] 私聊 b5cf3031）：
      // 原来只给 user/assistant 从「剩余消息 MAX(sequence)+1」连续发号，system 留在旧号不动。
      // user/assistant 每轮对账都重发一次号、号码越滚越大（该会话 214 条消息、sequence 排到
      // 1507），而报错还停在 625 —— 相对位置被越挤越前。用户滚到对话底部，要往上翻 178 条
      // 对话才看得到那条「模型请求失败」，表现为「定时任务执行出错，对话框页面没有任何提示」。
      // 同一条链还让 user 与 assistant 的号段彻底分家（49 条回复挤在 1330..1378、128 条提问
      // 挤在 1379..1506），界面按 sequence 排出来就是一整片空白。
      // 读出来的顺序即重排时的稳定次序（同 created_at 时保持原有相对位置）。
      const preservedRows = this.db
        .prepare(
          `
          SELECT id, created_at, COALESCE(sequence, 0) as sequence
          FROM cowork_messages
          WHERE session_id = ? AND type NOT IN ('user', 'assistant')
          ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
        `,
        )
        .all(sessionId) as Array<{ id: string; created_at: number; sequence: number }>;

      // Delete all existing user/assistant messages for this session
      this.db
        .prepare(
          "DELETE FROM cowork_messages WHERE session_id = ? AND type IN ('user', 'assistant')",
        )
        .run(sessionId);

      // 待插入的新条目先攒起来，不在这里发号 —— 循环结束后与 preservedRows 合并重排。
      const pendingInserts: Array<{
        id: string;
        role: 'user' | 'assistant';
        text: string;
        metadata: Record<string, unknown>;
        timestamp: number;
      }> = [];
      let lastUserMessageAt: number | null = null;
      // 诊断计数器：落到末级 `?? now` 兜底的消息数 + 样例（见循环后的那条日志）。
      // 加它的原因见下方 messageTimestamp 处的注释。
      let nowFallbackCount = 0;
      const nowFallbackSamples: string[] = [];

      for (const entry of authoritative) {
        const existingKey = `${entry.role}\x1f${entry.text}`;
        // 同一条消息（role + 正文全等）沿用本地原 id：产物 id 由 messageId 派生，
        // id 一漂移卡片就掉（见 existingIds 的注释）。
        const id = existingIds.get(existingKey)?.shift() ?? uuidv4();
        const baseMetadata = { isStreaming: false, isFinal: true };
        const mergedMetadata: Record<string, unknown> = entry.metadata
          ? { ...baseMetadata, ...entry.metadata }
          : baseMetadata;
        const matchingExistingTimestamps = existingTimestamps.get(existingKey);
        const existingTimestamp = matchingExistingTimestamps?.shift();
        // 回填本地原有的真 model。权威侧这次若是**空**的就必须回填 —— 引擎 chat.history
        // 给 assistant 行的是记账标记 `delivery-mirror`（入口已拦掉，所以到这里是空），
        // 不回填则消息底下的模型名位置空白（2026-09-28 用户已连报两次）。
        // 两级优先，顺序是刻意的：
        //   1. `type\x1fcontent` 精确匹配 —— 同一条消息自己上一轮存下的模型，最准；
        //   2. 同 run 兜底 —— 过程消息在引擎侧压根没有模型，只有这一级能救，
        //      判据与实测见 existingModelsByRunKey 的注释。
        // ⚠️ 只对 assistant 回填：user 消息的 metadata 里**也带** run key，不加这道闸
        // 会把模型名写到用户消息上（渲染层 user 侧本不显示模型名，那是脏数据）。
        // 为什么不能只拦入口、为什么判据要具名：见 readReusableLocalModel 的注释。
        const existingRunKey = readCronRunSessionKey(mergedMetadata);
        const finalMetadata = entry.role === 'assistant'
          ? applyReusableLocalModel(
            mergedMetadata,
            existingModels.get(existingKey)?.shift()
              ?? (existingRunKey ? existingModelsByRunKey.get(existingRunKey) : undefined),
          )
          : mergedMetadata;
        const normalizedEntryTimestamp = normalizeMessageTimestamp(entry.timestamp);
        const messageTimestamp = normalizedEntryTimestamp
          ?? existingTimestamp
          ?? now;
        // 末级兜底统计（权威侧与本地历史**都**没有时间戳时才走到 `now`）。
        //
        // 为什么要专门统计它：`now` 是方法开头取的**同一个** Date.now()，同一次替换里
        // 落到这一级的消息 created_at 会**完全相同** —— 而渲染层的「本轮耗时」正是
        // turn 起点（user 消息 timestamp）与终点（turn 内最大 timestamp）相减，
        // 差值因此恒为 0，界面写出「已完成 · 0s」（2026-09-28 用户实机报
        //「这块时间也不对」/「执行完成居然没有完成时间？」）。
        // 2026-09-28 实机会话 f26561a6（[定时] 科技早报）就是这种形状：seq=22/23/24
        // 三条 created_at 一字不差，而同一会话 10:26 那批的时间戳却正常递增。
        // 两批的差别只可能在「引擎 chat.history 有没有带 timestamp」——线上日志里
        // CronHistorySync 不打这个字段，所以在此埋点，下一次复现即可定位到底哪一级丢的。
        if (normalizedEntryTimestamp == null && existingTimestamp === undefined) {
          nowFallbackCount += 1;
          if (nowFallbackSamples.length < 3) {
            nowFallbackSamples.push(`${entry.role}: ${entry.text.slice(0, 24).replace(/\s+/g, ' ')}`);
          }
        }
        if (entry.role === 'user') {
          lastUserMessageAt = Math.max(lastUserMessageAt ?? 0, messageTimestamp);
        }
        pendingInserts.push({
          id,
          role: entry.role,
          text: entry.text,
          metadata: finalMetadata,
          timestamp: messageTimestamp,
        });
      }

      // ── 按 created_at 统一重排整个会话的 sequence ──
      // 保留消息与新条目合并后一次性连续发号（1..N），让 sequence 恒等于真实时间序。
      // 于是报错（system）落回它真正发生的位置、user 与 assistant 自然交错，
      // 号段也不再随每轮对账膨胀。同 created_at 时保留消息在前（它们先落库）。
      const updateSequence = this.db.prepare(
        'UPDATE cowork_messages SET sequence = ? WHERE id = ? AND session_id = ?',
      );
      const insertMessage = this.db.prepare(
        `
          INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `,
      );
      const rebuildOrder: Array<
        | { kind: 'preserved'; id: string; ts: number; tie: number; sequence: number }
        | { kind: 'new'; row: (typeof pendingInserts)[number]; ts: number; tie: number }
      > = [
        ...preservedRows.map((row, index) => ({
          kind: 'preserved' as const,
          id: row.id,
          ts: row.created_at,
          tie: index,
          sequence: row.sequence,
        })),
        ...pendingInserts.map((row, index) => ({
          kind: 'new' as const,
          row,
          ts: row.timestamp,
          tie: 1e9 + index,
        })),
      ];
      rebuildOrder.sort((a, b) => a.ts - b.ts || a.tie - b.tie);
      let nextSeq = 1;
      for (const item of rebuildOrder) {
        if (item.kind === 'preserved') {
          // 号没变的不写，省掉绝大多数 UPDATE（长会话可达数千条）。
          if (item.sequence !== nextSeq) {
            updateSequence.run(nextSeq, item.id, sessionId);
          }
        } else {
          insertMessage.run(
            item.row.id,
            sessionId,
            item.row.role,
            item.row.text,
            JSON.stringify(item.row.metadata),
            item.row.timestamp,
            nextSeq,
          );
        }
        nextSeq += 1;
      }

      // 诊断日志：只在**真的**有消息落到末级兜底时打，正常路径（引擎给了时间戳，
      // 或本地历史能回填）一条都不打，不污染日志。判据与取证目的见上面
      // messageTimestamp 处的注释。
      if (nowFallbackCount > 0) {
        console.log(
          '[CoworkStore] replaceConversationMessages: no timestamp from the authoritative side or local history; these messages share one `now` and will read as 0s in the turn timer.',
          `Session ${sessionId}.`,
          `Affected ${nowFallbackCount} of ${authoritative.length}.`,
          `Samples: ${nowFallbackSamples.join(' | ')}.`,
        );
      }

      // Reconciliation runs repeatedly for channel-synced sessions: assistant
      // output must not reorder the session list, and updated_at never moves
      // backwards. Only a newer user message may advance it.
      if (lastUserMessageAt != null) {
        this.db
          .prepare('UPDATE cowork_sessions SET updated_at = MAX(updated_at, ?) WHERE id = ?')
          .run(lastUserMessageAt, sessionId);
      }
    });
  }

  replaceSessionMessages(
    sessionId: string,
    messages: CoworkMessageReplacementEntry[],
  ): void {
    const now = Date.now();

    this.writeSessionProjections([sessionId], () => {
      // 与 replaceConversationMessages 同源的问题、同一套修法：保留的 system 消息
      // （报错）也要纳入 created_at 重排，否则它留在旧号上被越挤越前，用户看不到。
      // 判据与实测见 replaceConversationMessages 里 preservedRows 的注释。
      const preservedRows = this.db
        .prepare(
          `
          SELECT id, created_at, COALESCE(sequence, 0) as sequence
          FROM cowork_messages
          WHERE session_id = ? AND type NOT IN ('user', 'assistant', 'tool_use', 'tool_result')
          ORDER BY COALESCE(sequence, created_at) ASC, created_at ASC, ROWID ASC
        `,
        )
        .all(sessionId) as Array<{ id: string; created_at: number; sequence: number }>;

      this.db
        .prepare(
          "DELETE FROM cowork_messages WHERE session_id = ? AND type IN ('user', 'assistant', 'tool_use', 'tool_result')",
        )
        .run(sessionId);

      const updateSequence = this.db.prepare(
        'UPDATE cowork_messages SET sequence = ? WHERE id = ? AND session_id = ?',
      );
      const insert = this.db.prepare(`
        INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);

      const prepared: Array<{
        id: string;
        type: string;
        content: string;
        metadata: string | null;
        timestamp: number;
      }> = [];
      let lastUserMessageAt: number | null = null;
      for (const message of messages) {
        const messageTimestamp = normalizeMessageTimestamp(message.timestamp) ?? now;
        if (message.type === 'user') {
          lastUserMessageAt = Math.max(lastUserMessageAt ?? 0, messageTimestamp);
        }
        prepared.push({
          id: uuidv4(),
          type: message.type,
          content: message.content,
          metadata: message.metadata ? stringifyCoworkMetadataForStorage(message.metadata) : null,
          timestamp: messageTimestamp,
        });
      }

      const rebuildOrder: Array<
        | { kind: 'preserved'; id: string; ts: number; tie: number; sequence: number }
        | { kind: 'new'; row: (typeof prepared)[number]; ts: number; tie: number }
      > = [
        ...preservedRows.map((row, index) => ({
          kind: 'preserved' as const,
          id: row.id,
          ts: row.created_at,
          tie: index,
          sequence: row.sequence,
        })),
        ...prepared.map((row, index) => ({
          kind: 'new' as const,
          row,
          ts: row.timestamp,
          tie: 1e9 + index,
        })),
      ];
      rebuildOrder.sort((a, b) => a.ts - b.ts || a.tie - b.tie);
      let sequence = 1;
      for (const item of rebuildOrder) {
        if (item.kind === 'preserved') {
          if (item.sequence !== sequence) {
            updateSequence.run(sequence, item.id, sessionId);
          }
        } else {
          insert.run(
            item.row.id,
            sessionId,
            item.row.type,
            item.row.content,
            item.row.metadata,
            item.row.timestamp,
            sequence,
          );
        }
        sequence += 1;
      }

      if (lastUserMessageAt != null) {
        this.db
          .prepare('UPDATE cowork_sessions SET updated_at = MAX(updated_at, ?) WHERE id = ?')
          .run(lastUserMessageAt, sessionId);
      }
    });
  }

  /** Read one message's persisted metadata without materializing the session. */
  getMessageMetadata(sessionId: string, messageId: string): CoworkMessageMetadata | null {
    const rows = this.getAll<{ metadata: string | null }>(
      'SELECT metadata FROM cowork_messages WHERE id = ? AND session_id = ?',
      [messageId, sessionId],
    );
    const raw = rows[0]?.metadata;
    if (!raw) return null;
    try {
      return JSON.parse(raw) as CoworkMessageMetadata;
    } catch {
      return null;
    }
  }

  updateMessage(
    sessionId: string,
    messageId: string,
    updates: { content?: string; metadata?: CoworkMessageMetadata },
  ): void {
    const setClauses: string[] = [];
    const values: (string | number | null)[] = [];

    if (updates.content !== undefined) {
      setClauses.push('content = ?');
      values.push(updates.content);
    }
    if (updates.metadata !== undefined) {
      setClauses.push('metadata = ?');
      values.push(updates.metadata ? stringifyCoworkMetadataForStorage(updates.metadata) : null);
    }

    if (setClauses.length === 0) return;

    values.push(messageId);
    values.push(sessionId);
    // Intentionally leaves session updated_at untouched: this runs for every
    // streaming delta and would make concurrent runs fight over list order.
    this.db
      .prepare(
        `
      UPDATE cowork_messages
      SET ${setClauses.join(', ')}
      WHERE id = ? AND session_id = ?
    `,
      )
      .run(...values);
  }

  // Config operations
  getConfig(): CoworkConfig {
    const configKeys = [
      'workingDirectory',
      'executionMode',
      'agentEngine',
      'memoryEnabled',
      'memoryImplicitUpdateEnabled',
      'memoryLlmJudgeEnabled',
      'memoryGuardLevel',
      'memoryUserMemoriesMaxItems',
      'skipMissedJobs',
      'openClawHeartbeatEnabled',
      'embeddingEnabled',
      'embeddingProvider',
      'embeddingModel',
      'embeddingLocalModelPath',
      'embeddingVectorWeight',
      'embeddingRemoteBaseUrl',
      'embeddingRemoteApiKey',
      'dreamingEnabled',
      'dreamingFrequency',
      'dreamingModel',
      'dreamingTimezone',
      'skillWorkshopAutonomousEnabled',
      'skillWorkshopScanIntervalDays',
      'skillWorkshopLastDisabledAt',
    ] as const;
    // ⚠️ **2026-11-07：必须 ORDER BY，且同一 key 只留第一条。**
    //   `cowork_config` 的主键是 `(owner_account_key, key)` 复合键，账号隔离 2026-10-08 下线后
    //   读侧不再按 owner 过滤 ⇒ 同一个 key 在库里**可以有多行**（换过登录账号 / owner key
    //   变过就多一行，旧行没有任何清理逻辑）。
    //   原写法是裸 `SELECT key, value` + `new Map(rows.map(...))`：Map 是「后写覆盖先写」，
    //   等于「哪一行生效」完全交给 SQLite 的返回顺序，**没有任何保证**。
    //   真机实证（2026-11-07，NextWorkDev 库）：`skillWorkshopAutonomousEnabled` 有两行、
    //   值相反（`1` / `0`），于是出现「关掉开关切个 tab 回来又变成开」这类跳变；周期同理
    //   （用户报的「选了 1 天回来变 7 天」）。
    //   现口径**对齐 setConfig 里读上一状态那处**（`ORDER BY updated_at DESC LIMIT 1`）：
    //   一律取**最近写入**的那一行。
    const configRows = this.getAll<{ key: string; value: string }>(
      `SELECT key, value FROM cowork_config
       WHERE key IN (${configKeys.map(() => '?').join(', ')})
       ORDER BY updated_at DESC`,
      [...configKeys],
    );
    // 先到的（updated_at 最新）留下；同一 key 后续的旧行直接丢弃。
    const cfg = new Map<string, string>();
    for (const row of configRows) {
      if (!cfg.has(row.key)) cfg.set(row.key, row.value);
    }

    return {
      workingDirectory: cfg.get('workingDirectory') || getDefaultWorkingDirectory(),
      systemPrompt: getDefaultSystemPrompt(),
      executionMode: 'local' as CoworkExecutionMode,
      agentEngine: 'openclaw' as CoworkAgentEngine,
      memoryEnabled: parseBooleanConfig(cfg.get('memoryEnabled'), DEFAULT_MEMORY_ENABLED),
      memoryImplicitUpdateEnabled: parseBooleanConfig(
        cfg.get('memoryImplicitUpdateEnabled'),
        DEFAULT_MEMORY_IMPLICIT_UPDATE_ENABLED,
      ),
      memoryLlmJudgeEnabled: parseBooleanConfig(
        cfg.get('memoryLlmJudgeEnabled'),
        DEFAULT_MEMORY_LLM_JUDGE_ENABLED,
      ),
      memoryGuardLevel: normalizeMemoryGuardLevel(cfg.get('memoryGuardLevel')),
      memoryUserMemoriesMaxItems: clampMemoryUserMemoriesMaxItems(
        Number(cfg.get('memoryUserMemoriesMaxItems')),
      ),
      skipMissedJobs: parseBooleanConfig(cfg.get('skipMissedJobs'), true),
      openClawHeartbeatEnabled: parseBooleanConfig(cfg.get('openClawHeartbeatEnabled'), false),
      embeddingEnabled: parseBooleanConfig(cfg.get('embeddingEnabled'), DEFAULT_EMBEDDING_ENABLED),
      embeddingProvider: cfg.get('embeddingProvider') || DEFAULT_EMBEDDING_PROVIDER,
      embeddingModel: cfg.get('embeddingModel') || DEFAULT_EMBEDDING_MODEL,
      embeddingLocalModelPath: cfg.get('embeddingLocalModelPath') || DEFAULT_EMBEDDING_LOCAL_MODEL_PATH,
      embeddingVectorWeight: parseEmbeddingVectorWeight(cfg.get('embeddingVectorWeight')),
      embeddingRemoteBaseUrl: cfg.get('embeddingRemoteBaseUrl') || DEFAULT_EMBEDDING_REMOTE_BASE_URL,
      embeddingRemoteApiKey: cfg.get('embeddingRemoteApiKey') || DEFAULT_EMBEDDING_REMOTE_API_KEY,
      dreamingEnabled: parseBooleanConfig(cfg.get('dreamingEnabled'), DEFAULT_DREAMING_ENABLED),
      dreamingFrequency: cfg.get('dreamingFrequency') || DEFAULT_DREAMING_FREQUENCY,
      dreamingModel: cfg.get('dreamingModel') || DEFAULT_DREAMING_MODEL,
      dreamingTimezone: cfg.get('dreamingTimezone') || DEFAULT_DREAMING_TIMEZONE,
      skillWorkshopAutonomousEnabled: parseBooleanConfig(cfg.get('skillWorkshopAutonomousEnabled'), DEFAULT_SKILL_WORKSHOP_AUTONOMOUS_ENABLED),
      skillWorkshopScanIntervalDays: parseSkillWorkshopScanIntervalDays(cfg.get('skillWorkshopScanIntervalDays')),
      skillWorkshopLastDisabledAt: parseIsoTimestampConfig(cfg.get('skillWorkshopLastDisabledAt')),
    };
  }

  setConfig(config: CoworkConfigUpdate): void {
    const now = Date.now();

    if (config.workingDirectory !== undefined) {
      this.upsertConfig('workingDirectory', config.workingDirectory, now);
    }
    if (config.executionMode !== undefined) {
      this.upsertConfig('executionMode', config.executionMode, now);
    }
    if (config.agentEngine !== undefined) {
      this.upsertConfig('agentEngine', 'openclaw', now);
    }
    if (config.memoryEnabled !== undefined) {
      this.upsertConfig('memoryEnabled', config.memoryEnabled ? '1' : '0', now);
    }
    if (config.memoryImplicitUpdateEnabled !== undefined) {
      this.upsertConfig('memoryImplicitUpdateEnabled', config.memoryImplicitUpdateEnabled ? '1' : '0', now);
    }
    if (config.memoryLlmJudgeEnabled !== undefined) {
      this.upsertConfig('memoryLlmJudgeEnabled', config.memoryLlmJudgeEnabled ? '1' : '0', now);
    }
    if (config.memoryGuardLevel !== undefined) {
      this.upsertConfig('memoryGuardLevel', normalizeMemoryGuardLevel(config.memoryGuardLevel), now);
    }
    if (config.memoryUserMemoriesMaxItems !== undefined) {
      this.upsertConfig('memoryUserMemoriesMaxItems', String(clampMemoryUserMemoriesMaxItems(config.memoryUserMemoriesMaxItems)), now);
    }
    if (config.skipMissedJobs !== undefined) {
      this.upsertConfig('skipMissedJobs', config.skipMissedJobs ? '1' : '0', now);
    }
    if (config.openClawHeartbeatEnabled !== undefined) {
      this.upsertConfig('openClawHeartbeatEnabled', config.openClawHeartbeatEnabled ? '1' : '0', now);
    }
    if (config.embeddingEnabled !== undefined) {
      this.upsertConfig('embeddingEnabled', config.embeddingEnabled ? '1' : '0', now);
    }
    if (config.embeddingProvider !== undefined) {
      this.upsertConfig('embeddingProvider', String(config.embeddingProvider), now);
    }
    if (config.embeddingModel !== undefined) {
      this.upsertConfig('embeddingModel', String(config.embeddingModel), now);
    }
    if (config.embeddingLocalModelPath !== undefined) {
      this.upsertConfig('embeddingLocalModelPath', String(config.embeddingLocalModelPath), now);
    }
    if (config.embeddingVectorWeight !== undefined) {
      this.upsertConfig('embeddingVectorWeight', String(Math.max(0, Math.min(1, config.embeddingVectorWeight))), now);
    }
    if (config.embeddingRemoteBaseUrl !== undefined) {
      this.upsertConfig('embeddingRemoteBaseUrl', String(config.embeddingRemoteBaseUrl), now);
    }
    if (config.embeddingRemoteApiKey !== undefined) {
      this.upsertConfig('embeddingRemoteApiKey', String(config.embeddingRemoteApiKey), now);
    }
    if (config.dreamingEnabled !== undefined) {
      this.upsertConfig('dreamingEnabled', config.dreamingEnabled ? '1' : '0', now);
    }
    if (config.dreamingFrequency !== undefined) {
      this.upsertConfig('dreamingFrequency', String(config.dreamingFrequency), now);
    }
    if (config.dreamingModel !== undefined) {
      this.upsertConfig('dreamingModel', String(config.dreamingModel), now);
    }
    if (config.dreamingTimezone !== undefined) {
      this.upsertConfig('dreamingTimezone', String(config.dreamingTimezone), now);
    }
    if (config.skillWorkshopAutonomousEnabled !== undefined) {
      // 「上次关闭时间」只在**开 → 关**这一跳写入（2026-10-31 需求方口径）。
      // 判据必须读库里的旧值：`CoworkConfigUpdate` 是部分更新，调用方只传
      // `{ skillWorkshopAutonomousEnabled: false }` 时这里没有任何「上一个状态」可用。
      // 重复写关态（旧值本来就是 0）不刷新时间，否则每点一下都会把「上次关闭」改掉。
      if (!config.skillWorkshopAutonomousEnabled) {
        // 读侧口径与 `getConfig` 保持一致：**不过滤 owner_account_key**（账号隔离已下线，
        // 主键里那一列只是历史遗留）。取 updated_at 最新的一条，避免多 owner 残留行时
        // 读到一个更旧的状态、把「已关」误判成「已开」而反复刷新关闭时间。
        const previousEnabled = parseBooleanConfig(
          this.getOne<{ value: string }>(
            'SELECT value FROM cowork_config WHERE key = ? ORDER BY updated_at DESC LIMIT 1',
            ['skillWorkshopAutonomousEnabled'],
          )?.value,
          DEFAULT_SKILL_WORKSHOP_AUTONOMOUS_ENABLED,
        );
        if (previousEnabled) {
          this.upsertConfig('skillWorkshopLastDisabledAt', new Date(now).toISOString(), now);
        }
      }
      this.upsertConfig('skillWorkshopAutonomousEnabled', config.skillWorkshopAutonomousEnabled ? '1' : '0', now);
    }
    if (config.skillWorkshopScanIntervalDays !== undefined) {
      this.upsertConfig('skillWorkshopScanIntervalDays', String(config.skillWorkshopScanIntervalDays), now);
    }
    // 允许显式覆盖（调试/还原用）；正常路径由上面那一段写入。
    if (config.skillWorkshopLastDisabledAt !== undefined) {
      this.upsertConfig('skillWorkshopLastDisabledAt', String(config.skillWorkshopLastDisabledAt), now);
    }
  }

  /**
   * Distinct session working directories with activity since the given
   * timestamp. Used by the cowork temp janitor to scope its sweep.
   */
  listRecentSessionCwds(sinceMs: number): string[] {
    const rows = this.getAll<{ cwd: string }>(
      `
      SELECT cwd FROM cowork_sessions
      WHERE cwd IS NOT NULL AND cwd != ''
      GROUP BY cwd
      HAVING MAX(updated_at) >= ?
    `,
      [sinceMs],
    );
    return rows.map(row => row.cwd);
  }

  /** Distinct working directories of the given sessions. */
  listSessionCwds(sessionIds: string[]): string[] {
    if (sessionIds.length === 0) return [];
    const placeholders = sessionIds.map(() => '?').join(', ');
    const rows = this.getAll<{ cwd: string }>(
      `SELECT DISTINCT cwd FROM cowork_sessions WHERE id IN (${placeholders}) AND cwd IS NOT NULL AND cwd != ''`,
      sessionIds,
    );
    return rows.map(row => row.cwd);
  }

  getAppLanguage(): 'zh' | 'en' {
    interface KvRow {
      value: string;
    }

    const row = this.getOne<KvRow>('SELECT value FROM kv WHERE key = ?', ['app_config']);
    if (!row?.value) {
      return 'zh';
    }

    try {
      const config = JSON.parse(row.value) as { language?: string };
      return config.language === 'en' ? 'en' : 'zh';
    } catch {
      return 'zh';
    }
  }

  private mapMemoryRow(row: CoworkUserMemoryRow): CoworkUserMemory {
    return {
      id: row.id,
      text: row.text,
      confidence: Number.isFinite(Number(row.confidence)) ? Number(row.confidence) : 0.7,
      isExplicit: Boolean(row.is_explicit),
      status: (row.status === 'stale' || row.status === 'deleted'
        ? row.status
        : 'created') as CoworkUserMemoryStatus,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at),
    };
  }

  private addMemorySource(memoryId: string, source?: CoworkUserMemorySourceInput): void {
    const now = Date.now();
    this.db
      .prepare(
        `
      INSERT INTO user_memory_sources (id, memory_id, session_id, message_id, role, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    `,
      )
      .run(
        uuidv4(),
        memoryId,
        source?.sessionId || null,
        source?.messageId || null,
        source?.role || 'system',
        now,
      );
  }

  private createOrReviveUserMemory(input: {
    text: string;
    confidence?: number;
    isExplicit?: boolean;
    source?: CoworkUserMemorySourceInput;
  }): { memory: CoworkUserMemory; created: boolean; updated: boolean } {
    const normalizedText = truncate(normalizeMemoryText(input.text), 360);
    if (!normalizedText) {
      throw new Error('Memory text is required');
    }

    const now = Date.now();
    const fingerprint = buildMemoryFingerprint(normalizedText);
    const confidence = Math.max(
      0,
      Math.min(1, Number.isFinite(input.confidence) ? Number(input.confidence) : 0.75),
    );
    const explicitFlag = input.isExplicit ? 1 : 0;

    let existing = this.getOne<CoworkUserMemoryRow>(
      `
      SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      FROM user_memories
      WHERE fingerprint = ? AND status != 'deleted'
      ORDER BY updated_at DESC
      LIMIT 1
    `,
      [fingerprint],
    );

    if (!existing) {
      const incomingSemanticKey = normalizeMemorySemanticKey(normalizedText);
      if (incomingSemanticKey) {
        const candidates = this.getAll<CoworkUserMemoryRow>(`
          SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
          FROM user_memories
          WHERE status != 'deleted'
          ORDER BY updated_at DESC
          LIMIT 200
        `, []);
        let bestCandidate: CoworkUserMemoryRow | null = null;
        let bestScore = 0;
        for (const candidate of candidates) {
          const candidateSemanticKey = normalizeMemorySemanticKey(candidate.text);
          if (!candidateSemanticKey) continue;
          const score = scoreMemorySimilarity(candidateSemanticKey, incomingSemanticKey);
          if (score <= bestScore) continue;
          bestScore = score;
          bestCandidate = candidate;
        }
        if (bestCandidate && bestScore >= MEMORY_NEAR_DUPLICATE_MIN_SCORE) {
          existing = bestCandidate;
        }
      }
    }

    if (existing) {
      const mergedText = choosePreferredMemoryText(existing.text, normalizedText);
      const mergedExplicit = existing.is_explicit ? 1 : explicitFlag;
      const mergedConfidence = Math.max(Number(existing.confidence) || 0, confidence);
      this.db
        .prepare(
          `
        UPDATE user_memories
        SET text = ?, fingerprint = ?, confidence = ?, is_explicit = ?, status = 'created', updated_at = ?
        WHERE id = ?
      `,
        )
        .run(
          mergedText,
          buildMemoryFingerprint(mergedText),
          mergedConfidence,
          mergedExplicit,
          now,
          existing.id,
        );
      this.addMemorySource(existing.id, input.source);
      const memory = this.getOne<CoworkUserMemoryRow>(
        `
        SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
        FROM user_memories
        WHERE id = ?
      `,
        [existing.id],
      );
      if (!memory) {
        throw new Error('Failed to reload updated memory');
      }
      return { memory: this.mapMemoryRow(memory), created: false, updated: true };
    }

    const id = uuidv4();
    this.db
      .prepare(
        `
      INSERT INTO user_memories (
        id, text, fingerprint, confidence, is_explicit, status, owner_account_key, created_at, updated_at, last_used_at
      ) VALUES (?, ?, ?, ?, ?, 'created', ?, ?, ?, NULL)
    `,
      )
      .run(
        id,
        normalizedText,
        fingerprint,
        confidence,
        explicitFlag,
        this.getOwnerAccountKey(),
        now,
        now,
      );
    this.addMemorySource(id, input.source);

    const memory = this.getOne<CoworkUserMemoryRow>(
      `
      SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      FROM user_memories
      WHERE id = ?
    `,
      [id],
    );
    if (!memory) {
      throw new Error('Failed to load created memory');
    }

    return { memory: this.mapMemoryRow(memory), created: true, updated: false };
  }

  listUserMemories(
    options: {
      query?: string;
      status?: CoworkUserMemoryStatus | 'all';
      limit?: number;
      offset?: number;
      includeDeleted?: boolean;
    } = {},
  ): CoworkUserMemory[] {
    const query = normalizeMemoryText(options.query || '');
    const includeDeleted = Boolean(options.includeDeleted);
    const status = options.status || 'all';
    const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 200)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));

    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (!includeDeleted && status === 'all') {
      clauses.push(`status != 'deleted'`);
    }
    if (status !== 'all') {
      clauses.push('status = ?');
      params.push(status);
    }
    if (query) {
      clauses.push('LOWER(text) LIKE ?');
      params.push(`%${query.toLowerCase()}%`);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

    const rows = this.getAll<CoworkUserMemoryRow>(
      `
      SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      FROM user_memories
      ${whereClause}
      ORDER BY updated_at DESC
      LIMIT ? OFFSET ?
    `,
      [...params, limit, offset],
    );

    return rows.map(row => this.mapMemoryRow(row));
  }

  createUserMemory(input: {
    text: string;
    confidence?: number;
    isExplicit?: boolean;
    source?: CoworkUserMemorySourceInput;
  }): CoworkUserMemory {
    const result = this.createOrReviveUserMemory(input);
    return result.memory;
  }

  updateUserMemory(input: {
    id: string;
    text?: string;
    confidence?: number;
    status?: CoworkUserMemoryStatus;
    isExplicit?: boolean;
  }): CoworkUserMemory | null {
    const current = this.getOne<CoworkUserMemoryRow>(
      `
      SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      FROM user_memories
      WHERE id = ?
    `,
      [input.id],
    );
    if (!current) return null;

    const now = Date.now();
    const nextText =
      input.text !== undefined ? truncate(normalizeMemoryText(input.text), 360) : current.text;
    if (!nextText) {
      throw new Error('Memory text is required');
    }
    const nextConfidence =
      input.confidence !== undefined
        ? Math.max(0, Math.min(1, Number(input.confidence)))
        : Number(current.confidence);
    const nextStatus =
      input.status &&
      (input.status === 'created' || input.status === 'stale' || input.status === 'deleted')
        ? input.status
        : current.status;
    const nextExplicit =
      input.isExplicit !== undefined ? (input.isExplicit ? 1 : 0) : current.is_explicit;

    this.db
      .prepare(
        `
      UPDATE user_memories
      SET text = ?, fingerprint = ?, confidence = ?, is_explicit = ?, status = ?, updated_at = ?
      WHERE id = ?
    `,
      )
      .run(
        nextText,
        buildMemoryFingerprint(nextText),
        nextConfidence,
        nextExplicit,
        nextStatus,
        now,
        input.id,
      );

    const updated = this.getOne<CoworkUserMemoryRow>(
      `
      SELECT id, text, fingerprint, confidence, is_explicit, status, created_at, updated_at, last_used_at
      FROM user_memories
      WHERE id = ?
    `,
      [input.id],
    );

    return updated ? this.mapMemoryRow(updated) : null;
  }

  deleteUserMemory(id: string): boolean {
    const now = Date.now();
    const memResult = this.db
      .prepare(
        `
      UPDATE user_memories
      SET status = 'deleted', updated_at = ?
      WHERE id = ?
    `,
      )
      .run(now, id);
    this.db
      .prepare(
        `
      UPDATE user_memory_sources
      SET is_active = 0
      WHERE memory_id = ?
    `,
      )
      .run(id);
    return memResult.changes > 0;
  }

  getUserMemoryStats(): CoworkUserMemoryStats {
    const rows = this.getAll<{
      status: string;
      is_explicit: number;
      count: number;
    }>(`
      SELECT status, is_explicit, COUNT(*) AS count
      FROM user_memories
      GROUP BY status, is_explicit
    `, []);

    const stats: CoworkUserMemoryStats = {
      total: 0,
      created: 0,
      stale: 0,
      deleted: 0,
      explicit: 0,
      implicit: 0,
    };

    for (const row of rows) {
      const count = Number(row.count) || 0;
      stats.total += count;
      if (row.status === 'created') stats.created += count;
      if (row.status === 'stale') stats.stale += count;
      if (row.status === 'deleted') stats.deleted += count;
      if (row.is_explicit) stats.explicit += count;
      else stats.implicit += count;
    }

    return stats;
  }

  autoDeleteNonPersonalMemories(): number {
    const rows = this.getAll<Pick<CoworkUserMemoryRow, 'id' | 'text'>>(
      `SELECT id, text FROM user_memories WHERE status = 'created'`,
      [],
    );
    if (rows.length === 0) return 0;

    const now = Date.now();
    let deleted = 0;
    for (const row of rows) {
      if (!shouldAutoDeleteMemoryText(row.text)) {
        continue;
      }
      this.db
        .prepare(
          `
        UPDATE user_memories
        SET status = 'deleted', updated_at = ?
        WHERE id = ?
      `,
        )
        .run(now, row.id);
      this.db
        .prepare(
          `
        UPDATE user_memory_sources
        SET is_active = 0
        WHERE memory_id = ?
      `,
        )
        .run(row.id);
      deleted += 1;
    }

    return deleted;
  }

  markMemorySourcesInactiveBySession(sessionId: string): void {
    this.db
      .prepare(
        `
      UPDATE user_memory_sources
      SET is_active = 0
      WHERE session_id = ? AND is_active = 1
    `,
      )
      .run(sessionId);
  }

  markOrphanImplicitMemoriesStale(): void {
    const now = Date.now();
    this.db
      .prepare(
        `
      UPDATE user_memories
      SET status = 'stale', updated_at = ?
      WHERE is_explicit = 0
        AND status = 'created'
        AND NOT EXISTS (
          SELECT 1
          FROM user_memory_sources s
          WHERE s.memory_id = user_memories.id AND s.is_active = 1
        )
    `,
      )
      .run(now);
  }

  private getLatestMessageByType(sessionId: string, type: 'user' | 'assistant'): string {
    const row = this.getOne<{ content: string }>(
      `
      SELECT content
      FROM cowork_messages
      WHERE session_id = ? AND type = ?
      ORDER BY created_at DESC, ROWID DESC
      LIMIT 1
    `,
      [sessionId, type],
    );
    return truncate((row?.content || '').replace(/\s+/g, ' ').trim(), 280);
  }

  conversationSearch(options: {
    query: string;
    maxResults?: number;
    before?: string;
    after?: string;
  }): CoworkConversationSearchRecord[] {
    const terms = extractConversationSearchTerms(options.query);
    if (terms.length === 0) return [];

    const maxResults = Math.max(1, Math.min(10, Math.floor(options.maxResults ?? 5)));
    const beforeMs = parseTimeToMs(options.before);
    const afterMs = parseTimeToMs(options.after);

    const likeClauses = terms.map(() => 'LOWER(m.content) LIKE ?');
    const clauses: string[] = ["m.type IN ('user', 'assistant')", `(${likeClauses.join(' OR ')})`];
    const params: Array<string | number> = terms.map(term => `%${term}%`);

    if (beforeMs !== null) {
      clauses.push('m.created_at < ?');
      params.push(beforeMs);
    }
    if (afterMs !== null) {
      clauses.push('m.created_at > ?');
      params.push(afterMs);
    }

    const rows = this.getAll<{
      session_id: string;
      title: string;
      updated_at: number;
      type: string;
      content: string;
      created_at: number;
    }>(
      `
      SELECT m.session_id, s.title, s.updated_at, m.type, m.content, m.created_at
      FROM cowork_messages m
      INNER JOIN cowork_sessions s ON s.id = m.session_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY m.created_at DESC
      LIMIT ?
    `,
      [...params, maxResults * 40],
    );

    const bySession = new Map<string, CoworkConversationSearchRecord>();
    for (const row of rows) {
      if (!row.session_id) continue;
      let current = bySession.get(row.session_id);
      if (!current) {
        current = {
          sessionId: row.session_id,
          title: row.title || 'Untitled',
          updatedAt: Number(row.updated_at) || 0,
          url: `https://claude.ai/chat/${row.session_id}`,
          human: '',
          assistant: '',
        };
        bySession.set(row.session_id, current);
      }

      const snippet = truncate((row.content || '').replace(/\s+/g, ' ').trim(), 280);
      if (row.type === 'user' && !current.human) {
        current.human = snippet;
      }
      if (row.type === 'assistant' && !current.assistant) {
        current.assistant = snippet;
      }

      if (bySession.size >= maxResults) {
        const complete = Array.from(bySession.values()).every(
          entry => entry.human && entry.assistant,
        );
        if (complete) break;
      }
    }

    const records = Array.from(bySession.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, maxResults)
      .map(entry => ({
        ...entry,
        human: entry.human || this.getLatestMessageByType(entry.sessionId, 'user'),
        assistant: entry.assistant || this.getLatestMessageByType(entry.sessionId, 'assistant'),
      }));

    return records;
  }

  recentChats(options: {
    n?: number;
    sortOrder?: 'asc' | 'desc';
    before?: string;
    after?: string;
  }): CoworkConversationSearchRecord[] {
    const n = Math.max(1, Math.min(20, Math.floor(options.n ?? 3)));
    const sortOrder = options.sortOrder === 'asc' ? 'asc' : 'desc';
    const beforeMs = parseTimeToMs(options.before);
    const afterMs = parseTimeToMs(options.after);

    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (beforeMs !== null) {
      clauses.push('updated_at < ?');
      params.push(beforeMs);
    }
    if (afterMs !== null) {
      clauses.push('updated_at > ?');
      params.push(afterMs);
    }

    const whereClause = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

    const rows = this.getAll<{
      id: string;
      title: string;
      updated_at: number;
    }>(
      `
      SELECT id, title, updated_at
      FROM cowork_sessions
      ${whereClause}
      ORDER BY updated_at ${sortOrder.toUpperCase()}
      LIMIT ?
    `,
      [...params, n],
    );

    return rows.map(row => ({
      sessionId: row.id,
      title: row.title || 'Untitled',
      updatedAt: Number(row.updated_at) || 0,
      url: `https://claude.ai/chat/${row.id}`,
      human: this.getLatestMessageByType(row.id, 'user'),
      assistant: this.getLatestMessageByType(row.id, 'assistant'),
    }));
  }

  // ========== Agent CRUD ==========

  listAgents(): Agent[] {
    if (!this.agentUsageReconciled) {
      reconcileAgentUsage(this.db);
      this.agentUsageReconciled = !this.db.inTransaction;
    }
    interface AgentRow {
      id: string;
      name: string;
      description: string;
      usage_example?: string | null;
      system_prompt: string;
      identity: string;
      model: string;
      working_directory?: string | null;
      icon: string;
      skill_ids: string;
      subagent_allow_agent_ids?: string | null;
      enabled: number;
      pinned?: number | null;
      pin_order?: number | null;
      sort_order?: number | null;
      is_default: number;
      source: string;
      preset_id: string;
      dialog_main_title?: string | null;
      dialog_sub_title?: string | null;
      quick_commands?: string | null;
      last_used_at?: number | null;
      market_update_time?: string | null;
      market_content_update_time?: string | null;
      created_at: number;
      updated_at: number;
    }

    const rows = this.getAll<AgentRow>(
      `
      SELECT * FROM agents
      ORDER BY COALESCE(sort_order, 2147483647) ASC, is_default DESC, created_at ASC
    `,
      [],
    );

    return rows.map(row => this.mapAgentRow(row));
  }

  getAgent(id: string): Agent | null {
    interface AgentRow {
      id: string;
      name: string;
      description: string;
      usage_example?: string | null;
      system_prompt: string;
      identity: string;
      model: string;
      working_directory?: string | null;
      icon: string;
      skill_ids: string;
      subagent_allow_agent_ids?: string | null;
      enabled: number;
      pinned?: number | null;
      pin_order?: number | null;
      sort_order?: number | null;
      is_default: number;
      source: string;
      preset_id: string;
      dialog_main_title?: string | null;
      dialog_sub_title?: string | null;
      quick_commands?: string | null;
      last_used_at?: number | null;
      market_update_time?: string | null;
      market_content_update_time?: string | null;
      created_at: number;
      updated_at: number;
    }

    const row = this.getOne<AgentRow>(`SELECT * FROM agents WHERE id = ?`, [id]);
    if (!row) return null;
    return this.mapAgentRow(row);
  }

  createAgent(request: CreateAgentRequest): Agent {
    const id =
      request.id ||
      request.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') ||
      uuidv4();
    const now = Date.now();

    // Ensure no duplicate ID
    const existing = this.getAgent(id);
    if (existing) {
      // Append timestamp to make unique
      return this.createAgent({ ...request, id: `${id}-${Date.now()}` });
    }

    let removedOrphanSessionCount = 0;
    this.runSessionTransaction(() => {
      removedOrphanSessionCount = this.deleteSessionsForAgent(id).length;

      this.db
        .prepare(
          `
        INSERT INTO agents (id, name, description, usage_example, system_prompt, identity, model, working_directory, icon, skill_ids, subagent_allow_agent_ids, enabled, is_default, source, preset_id, dialog_main_title, dialog_sub_title, quick_commands, last_used_at, market_update_time, market_content_update_time, owner_account_key, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          id,
          request.name,
          request.description || '',
          request.usageExample || null,
          request.systemPrompt || '',
          request.identity || '',
          request.model || '',
          // 主 agent 不持有 per-agent 工作目录，理由见 updateAgent 里的同名闸门。
          id === AgentId.Main ? '' : (request.workingDirectory || ''),
          normalizeAgentAvatarIcon(request.icon),
          JSON.stringify(normalizeStringIdList(request.skillIds)),
          JSON.stringify(normalizeStringIdList(request.subagentAllowAgentIds)),
          request.source || 'custom',
          request.presetId || '',
          request.dialogMainTitle || null,
          request.dialogSubTitle || null,
          JSON.stringify(request.quickCommands || []),
          request.marketUpdateTime || null,
          request.marketContentUpdateTime || null,
          this.getOwnerAccountKey(),
          this.getNextAgentSortOrder(),
          now,
          now,
        );
    });
    if (removedOrphanSessionCount > 0) {
      this.markOrphanImplicitMemoriesStale();
    }

    return this.getAgent(id)!;
  }

  // ⚠️ `backfillEmptyAgentModels(modelId)` 已于 2026-10-26 删除（曾由 main.ts 启动时调用）。
  //
  // 它把 `model` 为空的 agent 一律回填成平台默认模型。而 2026-10-26 起
  // `agents.model` 的语义是「这个员工最后一次的档位」—— **空 = 跟随 auto**（见
  // AgentManager.createAgent 与 renderer 的 persistAgentModelChoice）。留着它，
  // 用户每次拨到 auto、重启一轮就变回手选某个具体模型。
  //
  // 别再把它加回来，也别写任何"给空 model 补默认值"的迁移：空是有含义的状态。

  updateAgent(id: string, updates: UpdateAgentRequest): Agent | null {
    const existing = this.getAgent(id);
    if (!existing) return null;

    const now = Date.now();
    const setClauses: string[] = ['updated_at = ?'];
    const values: (string | number | null)[] = [now];

    if (updates.name !== undefined) {
      setClauses.push('name = ?');
      values.push(updates.name);
    }
    if (updates.description !== undefined) {
      setClauses.push('description = ?');
      values.push(updates.description);
    }
    if (updates.usageExample !== undefined) {
      setClauses.push('usage_example = ?');
      values.push(updates.usageExample || null);
    }
    if (updates.systemPrompt !== undefined) {
      setClauses.push('system_prompt = ?');
      values.push(updates.systemPrompt);
    }
    if (updates.identity !== undefined) {
      setClauses.push('identity = ?');
      values.push(updates.identity);
    }
    if (updates.model !== undefined) {
      setClauses.push('model = ?');
      values.push(updates.model);
    }
    if (updates.workingDirectory !== undefined) {
      // 主 agent 没有默认工作目录这个概念（2026-11-19 用户拍板：主 agent 新建对话
      // 一律用全局默认目录 cowork_config.workingDirectory；2026-11-27 复核并加本闸）。
      //
      // 为什么要在数据层拦：所有写入最终都收口到这里，而调用方绕不过——
      // profileService.save 用库里的现值拼 nextUpdates 整行写回，渲染层就算不传，
      // 历史值也会被原样续命。测试机现场（zskjyxgs，测试包）：主 agent 那行存着
      // 旧首页「记住上次选择」逻辑留下的 D:\app，设置面板里早已没有工作目录
      // 入口，用户看不到也改不掉，却每次保存都被再写一遍。
      // 数字员工的预设目录是另一回事，不受影响。
      const isMainAgent = id.trim() === AgentId.Main;
      const nextWorkingDirectory = isMainAgent ? '' : updates.workingDirectory;
      // 值没变就不进 SET：避免主 agent 每次保存都多一列无意义的 updated_at 触发项。
      if (nextWorkingDirectory !== (existing.workingDirectory || '')) {
        setClauses.push('working_directory = ?');
        values.push(nextWorkingDirectory);
      }
    }
    if (updates.icon !== undefined) {
      setClauses.push('icon = ?');
      values.push(normalizeAgentAvatarIcon(updates.icon));
    }
    if (updates.skillIds !== undefined) {
      setClauses.push('skill_ids = ?');
      values.push(JSON.stringify(normalizeStringIdList(updates.skillIds)));
    }
    if (updates.subagentAllowAgentIds !== undefined) {
      setClauses.push('subagent_allow_agent_ids = ?');
      values.push(JSON.stringify(normalizeStringIdList(updates.subagentAllowAgentIds)));
    }
    if (updates.enabled !== undefined) {
      setClauses.push('enabled = ?');
      values.push(updates.enabled ? 1 : 0);
    }
    if (updates.pinned !== undefined) {
      setClauses.push('pinned = ?');
      values.push(updates.pinned ? 1 : 0);
      if (updates.pinned) {
        const currentPinOrder = existing.pinOrder ?? null;
        const nextPinOrder = currentPinOrder ?? this.getNextAgentPinOrder();
        setClauses.push('pin_order = ?');
        values.push(nextPinOrder);
      } else {
        setClauses.push('pin_order = NULL');
      }
    }
    if (updates.dialogMainTitle !== undefined) {
      setClauses.push('dialog_main_title = ?');
      values.push(updates.dialogMainTitle || null);
    }
    if (updates.dialogSubTitle !== undefined) {
      setClauses.push('dialog_sub_title = ?');
      values.push(updates.dialogSubTitle || null);
    }
    if (updates.quickCommands !== undefined) {
      setClauses.push('quick_commands = ?');
      values.push(JSON.stringify(updates.quickCommands));
    }
    if (updates.marketUpdateTime !== undefined) {
      setClauses.push('market_update_time = ?');
      values.push(updates.marketUpdateTime || null);
    }
    if (updates.marketContentUpdateTime !== undefined) {
      setClauses.push('market_content_update_time = ?');
      values.push(updates.marketContentUpdateTime || null);
    }
    if (updates.sortOrder !== undefined) {
      setClauses.push('sort_order = ?');
      values.push(updates.sortOrder);
    }

    values.push(id);
    this.db.prepare(`UPDATE agents SET ${setClauses.join(', ')} WHERE id = ?`).run(...values);
    return this.getAgent(id);
  }

  markAgentAsUsed(id: string): void {
    const now = Date.now();
    this.db.prepare('UPDATE agents SET last_used_at = MAX(COALESCE(last_used_at, 0), ?), updated_at = ? WHERE id = ?').run(now, now, id);
  }

  markAgentReadAtEntry(id: string, entry: AgentReadEntry): void {
    const now = Date.now();
    // 任一入口点击即整体已读：同步清除 sidebar / agents_view 两处红点
    void entry;
    this.db.prepare(`UPDATE agents SET sidebar_read_at = ?, agents_view_read_at = ?, updated_at = ? WHERE id = ?`).run(now, now, now, id);
  }

  reorderAgents(agentIds: string[]): Agent[] {
    const normalizedIds = Array.from(new Set(agentIds.map(id => id.trim()).filter(Boolean)));
    if (normalizedIds.length === 0) return this.listAgents();

    const existingAgents = this.listAgents();
    const existingIds = new Set(existingAgents.map(agent => agent.id));
    const orderedIds = normalizedIds.filter(id => existingIds.has(id));
    if (orderedIds.length === 0) return this.listAgents();
    const orderedIdSet = new Set(orderedIds);
    const finalIds = [
      ...orderedIds,
      ...existingAgents
        .map(agent => agent.id)
        .filter(id => !orderedIdSet.has(id)),
    ];

    const now = Date.now();
    const updateSortOrder = this.db.prepare('UPDATE agents SET sort_order = ?, updated_at = ? WHERE id = ?');
    const reorder = this.db.transaction((ids: string[]) => {
      ids.forEach((id, index) => {
        updateSortOrder.run(index + 1, now, id);
      });
    });
    reorder(finalIds);
    return this.listAgents();
  }

  deleteAgent(id: string): boolean {
    if (id === AgentId.Main) return false; // Cannot delete default agent

    const deleted = this.runSessionTransaction((): boolean => {
      const result = this.db.prepare('DELETE FROM agents WHERE id = ? AND is_default = 0').run(id);
      if (result.changes === 0) {
        return false;
      }

      this.deleteSessionsForAgent(id);
      return true;
    });

    if (deleted) {
      this.markOrphanImplicitMemoriesStale();
    }
    return deleted;
  }

  private mapAgentRow(row: {
    id: string;
    name: string;
    description: string;
    usage_example?: string | null;
    system_prompt: string;
    identity: string;
    model: string;
    working_directory?: string | null;
    icon: string;
    skill_ids: string;
    subagent_allow_agent_ids?: string | null;
    enabled: number;
    pinned?: number | null;
    pin_order?: number | null;
    sort_order?: number | null;
    is_default: number;
    source: string;
    preset_id: string;
    dialog_main_title?: string | null;
    dialog_sub_title?: string | null;
    quick_commands?: string | null;
    last_used_at?: number | null;
    sidebar_read_at?: number | null;
    agents_view_read_at?: number | null;
    market_update_time?: string | null;
    market_content_update_time?: string | null;
    created_at: number;
    updated_at: number;
  }): Agent {
    const skillIds = parseStringIdList(row.skill_ids);
    const subagentAllowAgentIds = parseStringIdList(row.subagent_allow_agent_ids);
    let quickCommands: QuickCommand[] = [];
    try {
      if (row.quick_commands) {
        quickCommands = JSON.parse(row.quick_commands) as QuickCommand[];
      }
    } catch {
      quickCommands = [];
    }
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      usageExample: row.usage_example || undefined,
      systemPrompt: row.system_prompt,
      identity: row.identity,
      model: row.model,
      workingDirectory: row.working_directory || '',
      icon: row.icon,
      skillIds,
      subagentAllowAgentIds,
      enabled: Boolean(row.enabled),
      pinned: Boolean(row.pinned),
      pinOrder: row.pinned ? (row.pin_order ?? null) : null,
      sortOrder: row.sort_order ?? null,
      isDefault: Boolean(row.is_default),
      source: row.source as AgentSource,
      presetId: row.preset_id,
      dialogMainTitle: row.dialog_main_title || undefined,
      dialogSubTitle: row.dialog_sub_title || undefined,
      quickCommands: quickCommands.length > 0 ? quickCommands : undefined,
      lastUsedAt: row.last_used_at || null,
      sidebarReadAt: row.sidebar_read_at || null,
      agentsViewReadAt: row.agents_view_read_at || null,
      marketUpdateTime: row.market_update_time || undefined,
      marketContentUpdateTime: row.market_content_update_time || undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  getSessionIdByClaudeSessionId(claudeSessionId: string): string | null {
    const normalized = claudeSessionId.trim();
    if (!normalized) return null;
    const row = this.getOne<{ id: string }>(
      'SELECT id FROM cowork_sessions WHERE claude_session_id = ? LIMIT 1',
      [normalized],
    );
    return row?.id ?? null;
  }

  upsertSubagentChildSession(options: UpsertSubagentChildSessionOptions): CoworkSession {
    const existing = this.getSession(options.id, 0);
    const parent = this.getSession(options.parentSessionId, 0);
    const agent = this.getAgent(options.agentId);
    const now = Date.now();
    const createdAt = options.createdAt ?? existing?.createdAt ?? now;
    const title = options.title.trim() || agent?.name || options.agentId;
    const cwd = parent?.cwd || agent?.workingDirectory || '';
    const systemPrompt = agent?.systemPrompt || '';
    const modelOverride = existing?.modelOverride || '';
    const executionMode = parent?.executionMode || 'local';
    const activeSkillIds = agent?.skillIds ?? [];
    const status = options.status ?? 'running';

    this.writeSessionProjections([options.id], () => {
      if (existing) {
        this.db
          .prepare(
            `
            UPDATE cowork_sessions
            SET title = ?,
                claude_session_id = ?,
                status = ?,
                cwd = ?,
                system_prompt = ?,
                model_override = ?,
                execution_mode = ?,
                active_skill_ids = ?,
                agent_id = ?,
                parent_session_id = ?,
                updated_at = ?
            WHERE id = ?
          `,
          )
          .run(
            title,
            options.childSessionKey,
            status,
            cwd,
            systemPrompt,
            modelOverride,
            executionMode,
            JSON.stringify(activeSkillIds),
            options.agentId,
            options.parentSessionId,
            now,
            options.id,
          );
      } else {
        this.db
          .prepare(
            `
            INSERT INTO cowork_sessions (
              id, title, claude_session_id, status, cwd, system_prompt, model_override,
              execution_mode, active_skill_ids, agent_id, pinned, pin_order,
              parent_session_id, owner_account_key, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?)
          `,
          )
          .run(
            options.id,
            title,
            options.childSessionKey,
            status,
            cwd,
            systemPrompt,
            modelOverride,
            executionMode,
            JSON.stringify(activeSkillIds),
            options.agentId,
            options.parentSessionId,
            this.getOwnerAccountKey(),
            createdAt,
            now,
          );
      }
    });

    const session = this.getSession(options.id, 0);
    if (!session) {
      throw new Error(`Subagent child session ${options.id} could not be loaded`);
    }
    return session;
  }

  private getNextAgentPinOrder(): number {
    const row = this.getOne<{ max_order: number | null }>(
      'SELECT MAX(pin_order) as max_order FROM agents WHERE pinned = 1',
    );
    return (row?.max_order ?? 0) + 1;
  }

  private getNextAgentSortOrder(): number {
    const row = this.getOne<{ max_order: number | null }>(
      'SELECT MAX(sort_order) as max_order FROM agents',
    );
    return (row?.max_order ?? 0) + 1;
  }

  // ─── User Plugins ───────────────────────────────────────────────────

  listUserPlugins(): UserInstalledPlugin[] {
    const rows = this.getAll<{
      plugin_id: string;
      source: string;
      spec: string;
      registry: string | null;
      version: string | null;
      enabled: number;
      installed_at: number;
      config: string | null;
    }>(
      'SELECT * FROM user_plugins ORDER BY installed_at ASC',
      [],
    );

    return rows.map(row => ({
      pluginId: row.plugin_id,
      source: row.source as PluginSource,
      spec: row.spec,
      registry: row.registry || undefined,
      version: row.version || undefined,
      enabled: Boolean(row.enabled),
      installedAt: row.installed_at,
      config: row.config ? JSON.parse(row.config) as Record<string, unknown> : undefined,
    }));
  }

  addUserPlugin(plugin: UserInstalledPlugin): void {
    this.db.prepare(
      `INSERT INTO user_plugins (owner_account_key, plugin_id, source, spec, registry, version, enabled, installed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner_account_key, plugin_id) DO UPDATE SET
         source = excluded.source,
         spec = excluded.spec,
         registry = excluded.registry,
         version = excluded.version,
         enabled = excluded.enabled,
         installed_at = excluded.installed_at`,
    ).run(
      this.getOwnerAccountKey(),
      plugin.pluginId,
      plugin.source,
      plugin.spec,
      plugin.registry || null,
      plugin.version || null,
      plugin.enabled ? 1 : 0,
      plugin.installedAt,
    );
  }

  removeUserPlugin(pluginId: string): void {
    this.db
      .prepare('DELETE FROM user_plugins WHERE plugin_id = ?')
      .run(pluginId);
  }

  setUserPluginEnabled(pluginId: string, enabled: boolean): void {
    this.db.prepare('UPDATE user_plugins SET enabled = ? WHERE plugin_id = ?')
      .run(enabled ? 1 : 0, pluginId);
  }

  getUserPluginConfig(pluginId: string): Record<string, unknown> | null {
    const row = this.getOne<{ config: string | null }>(
      'SELECT config FROM user_plugins WHERE plugin_id = ?',
      [pluginId],
    );
    if (!row?.config) return null;
    try {
      return JSON.parse(row.config) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  setUserPluginConfig(pluginId: string, config: Record<string, unknown>): void {
    this.db.prepare('UPDATE user_plugins SET config = ? WHERE plugin_id = ?')
      .run(JSON.stringify(config), pluginId);
  }

  getUserPlugin(pluginId: string): UserInstalledPlugin | undefined {
    const row = this.getOne<{
      plugin_id: string;
      source: string;
      spec: string;
      registry: string | null;
      version: string | null;
      enabled: number;
      installed_at: number;
      config: string | null;
    }>(
      'SELECT * FROM user_plugins WHERE plugin_id = ?',
      [pluginId],
    );

    if (!row) return undefined;
    return {
      pluginId: row.plugin_id,
      source: row.source as PluginSource,
      spec: row.spec,
      registry: row.registry || undefined,
      version: row.version || undefined,
      enabled: Boolean(row.enabled),
      installedAt: row.installed_at,
      config: row.config ? JSON.parse(row.config) as Record<string, unknown> : undefined,
    };
  }
}
