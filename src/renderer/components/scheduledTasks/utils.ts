import cronstrue from 'cronstrue/i18n';

import { classifyErrorKey, CoworkErrorI18nKey, isLobsterAIQuotaExhaustedError, looksLikeLocalizedErrorCopy } from '../../../common/coworkErrorClassify';
import { stripCronCurrentConversationBlock } from '../../../common/cronCurrentConversation';
import { stripCronRecentRunHistoryBlock } from '../../../common/cronRecentRunHistory';
import { stripCronUnattendedPreamble } from '../../../common/cronUnattendedPreamble';
import { stripCronWeekdayAnchorBlock } from '../../../common/cronWeekdayAnchor';
import { stripCronWorkspaceMemoryBlock } from '../../../common/cronWorkspaceMemory';
import { DeliveryChannel, DeliveryMode } from '../../../scheduledTask/constants';
import { isScheduledTaskModelUnavailableError } from '../../../scheduledTask/modelUnavailable';
import {
  CRON_DELIVERY_CHANNEL_UNAVAILABLE_RE,
  isLocalProviderSkippedError,
  resolveScheduledTaskOnlyErrorKey,
} from '../../../scheduledTask/scheduledTaskOnlyErrorKeys';
import {
  DEFAULT_AGENT_TURN_TIMEOUT_SECONDS,
  isScheduledTaskTimeoutFailure,
  TIMEOUT_DURATION_TOLERANCE_MS,
} from '../../../scheduledTask/timeoutFailure';
import type {
  Schedule,
  ScheduleCron,
  ScheduledTask,
  ScheduledTaskChannelOption,
  ScheduledTaskConversationOption,
  ScheduledTaskDelivery,
  ScheduledTaskPayload,
} from '../../../scheduledTask/types';
import { replaceOpenClawBrandText } from '../../../shared/branding/openClawBrandText';
import {
  imConversationDisplayName,
  ImPeerKind,
  parseImConversationId,
  PlatformRegistry,
} from '../../../shared/platform';
import { i18nService } from '../../services/i18n';
import type { Model } from '../../store/slices/modelSlice';
import { sanitizeUserVisibleBrandText } from '../../utils/brandSanitizer';
import { resolveOpenClawModelRef } from '../../utils/openclawModelRef';

// [2026-11-04] 定时任务专属报错表（resolveScheduledTaskOnlyErrorKey）已抽到
// src/scheduledTask/scheduledTaskOnlyErrorKeys.ts —— main 侧落库链
// （openclawRuntimeAdapter.surfaceCronRunFailureMessage）当天接入共用，为的是
// 同一句引擎原文在对话流错误卡 / 错误条 / 任务详情页 / 运行历史说同一句话
// （2026-10-15 现场「访问流量太密集啦」vs「当前任务模型暂不可用」就是这两张
// 表的分叉）。这里 re-export 维持旧 import 路径不变。
export { resolveScheduledTaskOnlyErrorKey };
export { isLocalProviderSkippedError };

// OpenClaw appends a "Current time: ... (tz)\nReference UTC: ..." block to cron
// prompts as agent-facing context. Match either line anywhere so display paths
// can strip it. Display-only.
const CRON_TIME_CONTEXT_LINES_RE = /^(Current time:|Reference UTC:).*$/gm;

/**
 * 定时任务**专属**的报错归类 —— 只认「只有定时任务这条链路才会产生」的原因。
 *
 * 抽出来是为了让**对话侧**（coworkActiveError 的错误条与历史卡片）跟详情页说同一句话。
 * 2026-10-10 用户反馈：定时任务跑挂了，对话里那条报错跟定时任务详情页的失败原因对不上。
 * 差异就是这里这张表 —— 详情页先过它再过通用 `classifyErrorKey`，对话侧只过后者，
 * 于是同一句引擎原文在两边落成两种说法（「暂无可用渠道，请检查连接」vs「任务执行出错，
 * 请重试」这类）。方向由用户拍板：**以详情页为准**。
 *
 * 2026-11-04 起本体搬到 src/scheduledTask/scheduledTaskOnlyErrorKeys.ts（main 侧
 * 落库链也接进来了，同一失败全界面一句话）；此处保留说明与 re-export。
 *
 * 返回 i18n key；返回 null 表示这条报错不是定时任务特有的，调用方继续走通用链。
 */

/**
 * [2026-11-19 产品第 2 条] skipped run 的 error 值得向用户解释的判面之二：
 * 自动 slot 被同一任务在飞的手动轮盖住（引擎判词 CRON_SLOT_OVERLAPPED_MANUAL_RUN
 * _ERROR，归类成 scheduledTasksRunSlotOverlappedByManualRun）。与本地 provider
 * 探活失败同待遇：运行历史行黄字说明 + 详情/弹窗头部黄字，不读成报错。
 */
export function isSlotOverlappedByManualRunError(raw: string): boolean {
  return /cron scheduled slot skipped: overlapped by an active manual run/i.test(raw);
}

/**
 * BUG-004（2026-11-03）：超时判定证据。引擎跑满墙钟上限的失败有两个出口两种
 * 形态：job 级 error 保留原文（`LLM request timed out.`，classify 本来就是
 * ModelResponseTimeout，文案正确）；chat 出口（message processed）被引擎洗成
 * `⚠️ Agent couldn't generate a response. …`（classify=ModelNoVisibleReply），
 * 于是运行历史/详情页显示「思考已完成，但没有输出内容」—— 真因是超时，文案
 * 指错方向。时长贴上限（durationMs）是唯一没被洗掉的硬证据，判据与 main 侧
 * 自动重试共用（scheduledTask/timeoutFailure.ts）。命中时三个界面（详情页 /
 * 运行历史 / 运行弹窗）把误导文案改写成超时文案；引擎原文照旧留在「技术详情」
 * 展开里 —— 用户拍板「超时就说是超时，并且记录报错内容」。
 */
export interface ScheduledTaskErrorEvidence {
  /** 单次 run 的 `run.durationMs`，或任务级 `task.state.lastDurationMs`。 */
  durationMs?: number | null;
  /** 任务 payload 的 agentTurn timeoutSeconds。跨任务列表（AllRunsHistory）
   * 拿不到时省略 —— 判据内部按引擎缺省 3600s 处理。 */
  timeoutSeconds?: number | null;
}

/**
 * [2026-11-07] 「应用退出/重启窗口内的失败」在定时任务三处界面（详情页 / 运行
 * 历史 / 运行弹窗）一律说会话流里那句 `coworkErrorCronRunNoResult`。
 *
 * 1106 现场（诊断包 定时 小妙招分享 0c3b20f5 / 定时 每日分享一首古诗 2e712cff /
 * 定时 英语口语对话）：任务正在跑时用户退出并重启应用，三个任务的**会话窗口**
 * 里落的都是同一句「本次定时任务运行失败：这一轮没有跑完，也没有任何结果。」
 * （surfaceDroppedCronRunNotice），可详情页读的**任务级** `job.state.lastError`
 * 却各自停在不同轮次的形态上，三处各不相同：
 *   - 小妙招 `cron: job interrupted by gateway restart` → CronRunInterruptedByRestart
 *   - 古诗 / 英语 `No API key found for provider "lobsterai-server" ...` → AuthMissing
 *     （重启后引擎凭证尚未同步完成的窗口里，定时任务照常触发，引擎按「没配
 *     provider」报出来）
 * 两种原文说的都是「跑的时候应用不在」，与原文案语义一致，只是角度不同；用户
 * 拍板统一成会话窗口那句（2026-11-07 AskUserQuestion：「统一成会话窗口那句」）。
 *
 * ⚠️ 只收这两个 key：`CronRunNoOutput`（跑完了没产出）、`CronModelPreflightSkipped`
 * （模型服务无响应、下个周期自动重试）是另外两种原因，不该被说成「应用退出」。
 * AuthMissing 在普通对话里仍是「定时任务触发时应用未启动」—— 这个函数就是
 * **定时任务展示口径**本身，收窄只发生在这里。
 */
const RESTART_WINDOW_ERROR_KEYS: ReadonlySet<string> = new Set([
  CoworkErrorI18nKey.CronRunInterruptedByRestart,
  CoworkErrorI18nKey.AuthMissing,
]);

/**
 * 余额不足两个面：`InsufficientBalance`（账上真没钱）与
 * `InsufficientBalanceForModelCost`（账上还有钱、但不够本轮按单价预算的预扣额）。
 *
 * [2026-11-26 用户/测试反馈，诊断包 定时 AI行业新闻 e5049c7e] 定时任务详情页把
 * 「预扣费额度失败, 用户剩余额度: ¥0.007926, 需要预扣费额度: ¥0.037166」说成
 * 「本轮预计消耗超出当前余额，可改用消耗更低的模型继续，或请企业管理员充值。」，
 * 而同一会话里（main 出口落库的错误卡）说的是「当前余额不足，请企业管理员充值
 * 后继续使用。」—— 并排看是两句不同的话。用户拍板：定时任务三处界面（详情页 /
 * 运行历史 / 运行弹窗）统一用企业版那句。
 *
 * 归类（classifyErrorKey）不动：`InsufficientBalanceForModelCost` 仍是独立 key，
 * main 侧自动换模型的判据与对话页文案都依赖它；这里只收口**定时任务展示文案**。
 * 对话页的「可改用消耗更低的模型」保留 —— 那条链路上换模型是真可执行的动作。
 */
const BALANCE_SHORTAGE_ERROR_KEYS: ReadonlySet<string> = new Set([
  CoworkErrorI18nKey.InsufficientBalance,
  CoworkErrorI18nKey.InsufficientBalanceForModelCost,
  // [2026-11-26 同日补充] 引擎洗过的 billing 模板（`⚠️ <provider> (<model>)
  // returned a billing error — …`，上游金额已丢；现场 job.state.lastError 就是
  // 这种形态）目前仍由 coworkErrorClassify 的 billing 宽规则判为
  // InsufficientBalance（ERROR_RULES 里 `billing` 那条），已在上面的第一项覆盖。
  // 若后续为它单独立 key（ProviderBillingRejected），需在此处同步补入；在那之前
  // 不能引用，否则类型检查会报 key 不存在。
  // 定时任务侧口径不变：这类形态视同余额不足 —— 详情页整块隐藏 + 运行历史/弹窗
  // 显示企业版那句。
]);

/** 这条报错是否属于余额不足（含「够别的、不够这一轮」的预扣费不足）。
 *  详情页用它把余额类失败**整块不显示**（2026-11-26 用户两次拍板收敛：余额是
 *  账号层面的问题，同一句已在运行历史行与对话里，详情页再挂一块只是重复）；
 *  运行历史 / 运行弹窗照常用统一后的企业版文案。 */
export function isScheduledTaskBalanceShortageError(raw: string): boolean {
  const errorKey = classifyErrorKey(raw);
  return errorKey !== null && BALANCE_SHORTAGE_ERROR_KEYS.has(errorKey);
}

/** 只有这些 classify 键的形态才需要改写：ModelResponseTimeout 本来就对，
 *  ownKey 命中的形态（操作者取消/投递渠道等）在进到这层之前就返回了。 */
const TIMEOUT_DISPLAY_REWRITE_KEYS: ReadonlySet<string> = new Set([
  CoworkErrorI18nKey.ModelNoVisibleReply,
  CoworkErrorI18nKey.ModelRequestFailed,
]);

function shouldRewriteAsTimeout(
  errorKey: string | null,
  lastError: string,
  evidence: ScheduledTaskErrorEvidence | undefined,
): boolean {
  if (!evidence) return false;
  if (errorKey !== null && !TIMEOUT_DISPLAY_REWRITE_KEYS.has(errorKey)) return false;
  return isScheduledTaskTimeoutFailure({
    lastError,
    durationMs: evidence.durationMs,
    timeoutSeconds: evidence.timeoutSeconds,
  });
}

/**
 * 运行详情弹窗是否要去拉会话内容（RunSessionModal.loadSession 的闸门）。
 *
 * 两个来源全部缺席时不必拉 —— 本地无 id 可查、也没有 sessionKey 可去引擎解析，
 * 拉也是空转，最后只会把「会话记录同步失败，请稍后重试」端给用户（2026-11-12
 * 测试反馈：没有会话的时候别展示同步失败，本来就没数据，加载也是失败）。
 *
 * 失败 / 跳过的 run 也不必拉 —— 这两类轮次**没有**「跑成功对应的一段会话」：
 * 要么根本没进模型（预检跳过）、要么被退出/重启打断，正文本来就不存在。用户
 * 口径（2026-11-12）：「定时任务报错的时候，只展示报错信息」。报错由弹窗顶部
 * 错误行承担（与运行历史列表行同函数同参数），正文区留空。
 *
 * 成功轮维持原逻辑：照常加载会话、按 run 切片渲染。
 */
export function shouldLoadRunSessionContent(input: {
  runStatus?: string | null;
  sessionId?: string | null;
  sessionKey?: string | null;
}): boolean {
  if (input.runStatus === 'error' || input.runStatus === 'skipped') return false;
  // 纯空白与缺席同视：引擎回填的空串会让 getSession('') / resolveSession 白跑一趟。
  return Boolean(input.sessionId?.trim() || input.sessionKey?.trim());
}

export function formatScheduledTaskLastError(
  lastError: string,
  evidence?: ScheduledTaskErrorEvidence,
): string {
  const ownKey = resolveScheduledTaskOnlyErrorKey(lastError);
  if (ownKey) {
    return i18nService.t(ownKey);
  }
  const errorKey = classifyErrorKey(lastError);
  // 「应用退出/重启窗口内的失败」统一成会话流那句（2026-11-07 用户拍板，
  // 理由与两面收窄的范围见 RESTART_WINDOW_ERROR_KEYS 的注释）。判据放在最前面
  // 是刻意的：这两个 key 一旦被下面的超时改写、余额改写或兜底碰过，三个任务就
  // 又会各说各的。
  if (errorKey !== null && RESTART_WINDOW_ERROR_KEYS.has(errorKey)) {
    return i18nService.t(CoworkErrorI18nKey.CronRunNoResult);
  }
  // 余额不足统一走企业版文案，与任务对话页（coworkErrorDisplay 的
  // translateCoworkErrorKey）说同一句。企业员工自己没有充值入口，「请充值后重试」
  // 对他不可执行 —— 2026-09-26 用户反馈：同一个余额不足，运行历史说「API 余额
  // 不足，请充值后重试。」、点进任务对话页说「当前余额不足，请企业管理员充值
  // 后继续使用」，并排看是两句不同的话。IM 回执同步（imGatewayManager）。
  // [2026-11-26] 预扣费不足（InsufficientBalanceForModelCost）也并入这一句：
  // 见 BALANCE_SHORTAGE_ERROR_KEYS 的注释（诊断包 e5049c7e 现场）。
  if (errorKey !== null && BALANCE_SHORTAGE_ERROR_KEYS.has(errorKey)) {
    return i18nService.t('coworkErrorEnterpriseInsufficientBalance');
  }
  // BUG-004：时长贴上限 + 文案被洗成 NoVisibleReply/ModelRequestFailed/兜底
  // 的形态 → 改写成超时文案（「超时就说是超时」）。判据内部对模型不可用/限流/
  // context overflow 互斥，那些形态不会走到这里被改错。
  if (shouldRewriteAsTimeout(errorKey, lastError, evidence)) {
    return i18nService.t(CoworkErrorI18nKey.ModelResponseTimeout);
  }
  if (errorKey) {
    return i18nService.t(errorKey);
  }
  // 兜底：任务详情页、运行历史、运行弹窗都不留英文原文（2026-09-24 用户要求
  // 「所有报错都要中文」）。空值原样返回（成功 run 的 error 是 null，调用方靠
  // 它判空）；读起来已经是中文的文案（引擎自己的友好提示、我们自己写的）也原样
  // 返回；剩下的英文模板统一换成通用失败提示 —— 引擎原文仍在 run.error /
  // lastError 与 main 日志里，要诊断具体原因时查那里。
  if (!lastError.trim()) return lastError;
  if (looksLikeLocalizedErrorCopy(lastError)) return lastError;
  return i18nService.t('coworkErrorUnknown');
}

/**
 * Format a single run's error for display. Applies the same friendly-copy
 * rewrite + brand sanitization used for the task-level lastError banner
 * (TaskDetail), so run-history rows and the run-session modal never leak
 * internal provider/brand names (e.g. lobsterai-server) to end users.
 * Returns '' for null/empty input (success runs).
 * `evidence`（BUG-004）：带上 run.durationMs / timeoutSeconds 时，被引擎洗成
 * 「没有输出内容」的超时失败会改写成超时文案（见 ScheduledTaskErrorEvidence）。
 */
export function formatScheduledTaskRunError(
  runError: string | null | undefined,
  evidence?: ScheduledTaskErrorEvidence,
): string {
  return sanitizeUserVisibleBrandText(
    formatScheduledTaskLastError(runError ?? '', evidence),
  );
}

/**
 * toast「运行任务失败: xxx」用的**窄**本地化：只翻引擎在 announce 靶标校验上
 * 抛的那三条（渠道不可用），其余原文一个字都不动。
 *
 * 为什么不一并走 `formatScheduledTaskLastError`：那个函数的兜底是「英文原文一律
 * 换成通用失败提示」，放进 toast 会把网关/模型那些带诊断价值的原文整句吞掉。
 * 这里要的只是「别让用户看到 `delivery.channel is not configured: NextWork-weixin`
 * 这种带内部渠道 id 的英文」。
 *
 * @returns 命中时返回中文文案；没命中返回 null，调用方按原样显示。
 */
export function localizeScheduledTaskDeliveryError(raw: string): string | null {
  if (!CRON_DELIVERY_CHANNEL_UNAVAILABLE_RE.test(raw)) return null;
  return i18nService.t('scheduledTasksDeliveryChannelUnavailable');
}

/**
 * 原始报错文本，仅当它被友好文案替换掉时才返回 —— 供界面上的「技术详情」展开。
 *
 * coworkErrorClassify 的注释里写明这是设计承诺（「the original stays available in
 * the technical-details disclosure」），对话侧兑现了（AssistantTurnBlock 的
 * SystemErrorTechnicalDetail），定时任务侧三个界面（详情页 / 运行历史 / 运行弹窗）
 * 一个都没兑现 —— 原文在 UI 层被彻底丢掉，剩下的只有一句没有信息量的兜底
 * 「任务执行出错，请重试」。2026-09-27 用户对着失败的任务连问三次「报错也没有？
 * 到底哪里干没了？」「warning 报错呢？」。brand 消毒也算替换（原文里的服务商名
 * 值得诊断时看一眼），所以按消毒后的结果比较。
 *
 * @param lastError 任务级 `task.state.lastError`，或单次 run 的 `run.error`。
 *   可能为 `null` / `undefined` / 空串（成功 run 就是这种），原样来自 gateway。
 * @param evidence BUG-004 超时判定证据（与 friendly 文案同源透传，保证判定
 *   一致）：改写成超时文案时原文必然 ≠ 文案，「技术详情」照旧展开引擎原文。
 * @returns 界面上「技术详情」该展开的原文：
 *   - 原文非空且被改写过（友好文案或 brand 消毒改变了它）→ 返回 trim 后的原文；
 *   - 原文为空（含只有空白）→ `null`；
 *   - 原文与友好文案一字不差 → `null`（没被吞，不必复读一遍）。
 *   调用方拿 `null` 就整块不渲染「技术详情」，所以返回 null 是常态、不是错误。
 */
export function resolveScheduledTaskErrorDetail(
  lastError: string | null | undefined,
  evidence?: ScheduledTaskErrorEvidence,
): string | null {
  const raw = (lastError ?? '').trim();
  if (!raw) return null;
  const friendly = formatScheduledTaskRunError(raw, evidence);
  return friendly && friendly !== raw ? raw : null;
}

const WEEKDAY_KEYS = [
  'scheduledTasksFormWeekSun',
  'scheduledTasksFormWeekMon',
  'scheduledTasksFormWeekTue',
  'scheduledTasksFormWeekWed',
  'scheduledTasksFormWeekThu',
  'scheduledTasksFormWeekFri',
  'scheduledTasksFormWeekSat',
] as const;

/**
 * Pad a number to 2 digits, e.g. 5 鈫?"05".
 */
function pad2(n: number): string {
  return n.toString().padStart(2, '0');
}

/**
 * Simple template: replace `{key}` placeholders with values.
 */
function tpl(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key) => vars[key] ?? '');
}

type ParsedField =
  | { type: 'any' }
  | { type: 'value'; value: number }
  | { type: 'step'; step: number }
  | { type: 'range'; from: number; to: number }
  | { type: 'list'; values: number[] };

/**
 * Parse a single cron field: '*', a number, a step ('*&#47;n'), a range ('from-to'),
 * or a comma-separated list of numbers ('0,6').
 * Returns null if the field uses unsupported syntax.
 */
function parseField(field: string): ParsedField | null {
  if (field === '*') return { type: 'any' };
  if (/^\d+$/.test(field)) return { type: 'value', value: Number(field) };
  const stepMatch = field.match(/^\*\/(\d+)$/);
  if (stepMatch) return { type: 'step', step: Number(stepMatch[1]) };
  const rangeMatch = field.match(/^(\d+)-(\d+)$/);
  if (rangeMatch) return { type: 'range', from: Number(rangeMatch[1]), to: Number(rangeMatch[2]) };
  if (/^\d+(?:,\d+)+$/.test(field)) {
    return { type: 'list', values: field.split(',').map(Number) };
  }
  return null;
}

/**
 * Parse a comma-separated list of numbers (e.g. "1,3,5").
 * Returns sorted array of numbers, or null if the field is not a simple comma list.
 */
function parseCommaSeparated(field: string): number[] | null {
  if (!/^\d+(,\d+)*$/.test(field)) return null;
  const values = field.split(',').map(Number);
  if (values.some(v => Number.isNaN(v))) return null;
  return [...values].sort((a, b) => a - b);
}

/**
 * Convert a standard 5-field cron expression into a human-readable i18n string.
 * Handles common patterns; falls back to "Cron 路 expr" for complex expressions.
 */
function formatCronExpr(schedule: ScheduleCron): string {
  const parts = schedule.expr.trim().split(/\s+/);
  if (parts.length !== 5) return fallbackCron(schedule);

  const [minRaw, hourRaw, domRaw, monRaw, dowRaw] = parts;
  const min = parseField(minRaw);
  const hour = parseField(hourRaw);
  const dom = parseField(domRaw);
  const mon = parseField(monRaw);
  const dow = parseField(dowRaw);

  // If any core field is unparseable, fall back (dow can be null for comma-separated)
  if (!min || !hour || !dom || !mon) return fallbackCron(schedule);

  // --- Every N minutes: */n * * * * ---
  if (
    min.type === 'step' &&
    hour.type === 'any' &&
    dom.type === 'any' &&
    mon.type === 'any' &&
    dow?.type === 'any'
  ) {
    if (min.step === 1) return i18nService.t('scheduledTasksCronEveryMinute');
    return tpl(i18nService.t('scheduledTasksCronEveryNMinutes'), { n: String(min.step) });
  }

  // --- Every N hours: fixed-min */n * * * ---
  if (
    min.type === 'value' &&
    hour.type === 'step' &&
    dom.type === 'any' &&
    mon.type === 'any' &&
    dow?.type === 'any'
  ) {
    if (hour.step === 1) return i18nService.t('scheduledTasksCronEveryHour');
    return tpl(i18nService.t('scheduledTasksCronEveryNHours'), { n: String(hour.step) });
  }

  // --- Every hour at fixed minute: M * * * * (e.g. 25 * * * *) ---
  if (
    min.type === 'value' &&
    hour.type === 'any' &&
    dom.type === 'any' &&
    mon.type === 'any' &&
    dow?.type === 'any'
  ) {
    return tpl(i18nService.t('scheduledTasksCronEveryHourAtMinute'), { min: pad2(min.value) });
  }

  // From here we need a fixed time (both minute and hour are concrete values)
  if (min.type !== 'value' || hour.type !== 'value') return fallbackCron(schedule);
  const time = `${pad2(hour.value)}:${pad2(min.value)}`;

  // --- Every day: M H * * * ---
  if (dom.type === 'any' && mon.type === 'any' && dow?.type === 'any') {
    return tpl(i18nService.t('scheduledTasksCronAtTime'), {
      schedule: i18nService.t('scheduledTasksCronEveryDay'),
      time,
    });
  }

  // --- Specific day-of-week: M H * * dow ---
  if (dom.type === 'any' && mon.type === 'any') {
    if (dow) {
      // Weekdays 1-5
      if (dow.type === 'range' && dow.from === 1 && dow.to === 5) {
        return tpl(i18nService.t('scheduledTasksCronAtTime'), {
          schedule: i18nService.t('scheduledTasksCronWeekdays'),
          time,
        });
      }
      // Weekends 0,6 or 6-0
      if (
        dow.type === 'range' &&
        ((dow.from === 6 && dow.to === 0) || (dow.from === 0 && dow.to === 6))
      ) {
        return tpl(i18nService.t('scheduledTasksCronAtTime'), {
          schedule: i18nService.t('scheduledTasksCronWeekends'),
          time,
        });
      }
      // Single weekday: M H * * 3
      if (dow.type === 'value' && dow.value >= 0 && dow.value <= 6) {
        const dayName = i18nService.t(WEEKDAY_KEYS[dow.value]);
        return tpl(i18nService.t('scheduledTasksCronAtTime'), {
          schedule: `${i18nService.t('scheduledTasksCronEveryWeek')}${dayName}`,
          time,
        });
      }
      // Weekday range (e.g. 1-3)
      if (dow.type === 'range' && dow.from >= 0 && dow.from <= 6 && dow.to >= 0 && dow.to <= 6) {
        const fromName = i18nService.t(WEEKDAY_KEYS[dow.from]);
        const toName = i18nService.t(WEEKDAY_KEYS[dow.to]);
        return tpl(i18nService.t('scheduledTasksCronAtTime'), {
          schedule: `${fromName}-${toName}`,
          time,
        });
      }
    } else {
      // Comma-separated weekdays: M H * * 1,3,5
      const days = parseCommaSeparated(dowRaw);
      if (days && days.length > 0 && days.every(d => d >= 0 && d <= 6)) {
        if (days.join(',') === '1,2,3,4,5') {
          return tpl(i18nService.t('scheduledTasksCronAtTime'), {
            schedule: i18nService.t('scheduledTasksCronWeekdays'),
            time,
          });
        }
        const separator = i18nService.getLanguage() === 'zh' ? '、' : ', ';
        const sortedDays =
          i18nService.getLanguage() === 'zh' ? [...days].sort((a, b) => (a || 7) - (b || 7)) : days;
        const dayNames = sortedDays.map(d => i18nService.t(WEEKDAY_KEYS[d]));
        return tpl(i18nService.t('scheduledTasksCronAtTime'), {
          schedule: `${i18nService.t('scheduledTasksCronEveryWeek')}${dayNames.join(separator)}`,
          time,
        });
      }
    }
  }

  // --- Monthly on specific day: M H dom * * ---
  if (dom.type === 'value' && mon.type === 'any' && dow?.type === 'any') {
    return tpl(i18nService.t('scheduledTasksCronAtMonthDay'), {
      schedule: i18nService.t('scheduledTasksCronEveryMonth'),
      day: String(dom.value),
      time,
    });
  }

  return fallbackCron(schedule);
}

function fallbackCron(schedule: ScheduleCron): string {
  const tzLabel = schedule.tz ? ` (${schedule.tz})` : '';
  try {
    const locale = i18nService.getLanguage() === 'zh' ? 'zh_CN' : 'en';
    const desc = cronstrue.toString(schedule.expr, { locale, use24HourTimeFormat: true });
    return `${desc}${tzLabel}`;
  } catch {
    return `Cron 路 ${schedule.expr}${tzLabel}`;
  }
}

export function formatScheduleLabel(schedule: Schedule): string {
  if (schedule.kind === 'at') {
    const date = new Date(schedule.at);
    if (Number.isFinite(date.getTime())) {
      return `${i18nService.t('scheduledTasksFormScheduleModeAt')} 路 ${formatDateTime(date)}`;
    }
    return i18nService.t('scheduledTasksFormScheduleModeAt');
  }

  if (schedule.kind === 'every') {
    const everyMs = schedule.everyMs;
    if (!Number.isFinite(everyMs) || everyMs <= 0) {
      return `${i18nService.t('scheduledTasksScheduleEvery')} -`;
    }
    if (everyMs % 86_400_000 === 0) {
      return `${i18nService.t('scheduledTasksScheduleEvery')} ${everyMs / 86_400_000} ${i18nService.t('scheduledTasksFormIntervalDays')}`;
    }
    if (everyMs % 3_600_000 === 0) {
      return `${i18nService.t('scheduledTasksScheduleEvery')} ${everyMs / 3_600_000} ${i18nService.t('scheduledTasksFormIntervalHours')}`;
    }
    return `${i18nService.t('scheduledTasksScheduleEvery')} ${Math.max(1, Math.round(everyMs / 60_000))} ${i18nService.t('scheduledTasksFormIntervalMinutes')}`;
  }

  return formatCronExpr(schedule);
}

/**
 * Locale-aware date-time formatting.
 * Chinese 鈫?24-hour clock; English 鈫?12-hour clock with AM/PM.
 */
export function formatDateTime(date: Date): string {
  const lang = i18nService.getLanguage();
  if (lang === 'zh') {
    return date.toLocaleString('zh-CN', { hour12: false });
  }
  return date.toLocaleString('en-US');
}

/**
 * Minute-precision date-time for schedule labels (last/next run). Seconds are
 * dropped: they are noise for schedules and belong only in run-history rows.
 */
export function formatDateTimeMinute(date: Date): string {
  const lang = i18nService.getLanguage();
  if (lang === 'zh') {
    return date.toLocaleString('zh-CN', {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  return date.toLocaleString('en-US', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '-';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms / 60_000)}m`;
}

/**
 * Live elapsed-time label for a running task, e.g. "42s", "3m 12s", "1h 05m".
 */
export function formatElapsedDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0s';
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/**
 * 引擎内部会话路由键，界面上不该出现。
 *
 * 形态是 OpenClaw 的 canonical session key `agent:<agentId>:<...>` —— 在对话里
 * 创建的任务落成 `agent:<agentId>:lobsterai:<sessionId>`（另有一种遗留前缀
 * `lobsterai:<sessionId>`，见 parseManagedSessionKey），IM 来源的任务落成
 * `agent:<agentId>:<platform>:...`（含整段 JSON SessionContext）。两者都是引擎
 * 内部标识：用户既看不懂，也无从操作。2026-10-09 用户对着任务详情页截图反馈
 * 「在对话里创建的定时任务存在 LobsterAi……不要显示类似字段，过滤掉」。
 *
 * 只用来决定「会话键」这一项渲染与否，不参与任何路由判断：会话键本身仍照常
 * 存库、照常传给 RunSessionModal 去加载会话。
 *
 * 判据取 `agent:` / `lobsterai:` 前缀（不枚举具体 agentId）：默认 agent 名叫
 * `lobsterai`、渠道 agent 名可自定义，前缀判据才不会漏。历史遗留的短形态
 * （`popo:ou_xxx` 这类 {platform}:{conversationId}）不匹配，保持原样展示。
 */
export function isEngineInternalSessionKey(sessionKey: string | null | undefined): boolean {
  const raw = (sessionKey ?? '').trim();
  return raw.startsWith('agent:') || raw.startsWith('lobsterai:');
}

/**
 * Remove the machine-routing "[cron:<id> <name>]" prefix and the engine-injected
 * "Current time: ... / Reference UTC: ..." context lines that OpenClaw appends to
 * cron prompts before they reach the agent. These are agent-facing metadata, not
 * user-typed content, so they are stripped from every display path. Display-only.
 *
 * Also drops the unattended-run preamble the engine appends to every cron prompt.
 * It is agent-facing boilerplate, not user input: leaving it in the transcript the
 * user reads makes the run look broken and buries the job's own instructions.
 * Runs recorded before that copy was localized still carry its English original.
 *
 * And the recent-run history block the engine injects on isolated jobs (so the
 * model avoids repeating earlier runs): agent-facing input too, and on a failed
 * run it is the only thing left after the prefix/time-block/preamble are gone,
 * so it reads like the run produced output when it did not (2026-10-13).
 *
 * 最近对话摘要块（`sessionTarget: "current"` 的任务才注入，见
 * src/common/cronCurrentConversation.ts）同理：块头 `Recent conversation:` 与
 * `- User:` / `- Assistant:` 行都是硬编码英文。它拼在路由前缀之后、任务正文
 * 之前，所以必须在剥掉 `[cron:…]` 前缀之后立刻处理 —— 剥离函数以「块头落在
 * 文首」为锚，晚一步就失配（2026-11-07：气泡顶部裸露英文块头）。
 *
 * 工作区每日记录块（isolated 任务才注入，见 src/common/cronWorkspaceMemory.ts）
 * 排在历轮回灌块之后，里面是用户的日记原文 —— 必须剥，且必须**先**剥：历轮回灌
 * 块的兜底锚是「文末」，它会先把后面的内容整段吞掉，之后就找不到记录块的头了。
 *
 * 日期星期对照表（2026-11-10 引擎新加的中文锚表，见 src/common/cronWeekdayAnchor.ts）
 * 紧跟 Current time 行之后，剥离清单当时没同步 —— 2026-11-11 用户在运行视图里
 * 看到 user 气泡顶着 30 行日期表。它以行形态为锚，插在时间行剥离之后即可，
 * 顺序上与历轮回灌/工作区记忆互不依赖。
 */
export function stripCronMetadataPrefix(text: string): string {
  return stripCronRecentRunHistoryBlock(
    stripCronWorkspaceMemoryBlock(
      stripCronUnattendedPreamble(
        stripCronWeekdayAnchorBlock(
          stripCronCurrentConversationBlock(
            text.replace(/^\s*\[cron:[^\]\n]*\]\s*/, ''),
          ).replace(CRON_TIME_CONTEXT_LINES_RE, ''),
        ),
      ),
    ),
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Format a future timestamp as a relative "time until" string.
 * e.g. "5 鍒嗛挓鍚? / "2 灏忔椂鍚? / "3 澶╁悗" (zh) or "in 5 min" / "in 2 h" / "in 3 d" (en)
 * Returns null if nextRunAtMs is null or in the past.
 */
export function formatNextRunRelative(nextRunAtMs: number | null): string | null {
  if (nextRunAtMs === null) return null;
  const diffMs = nextRunAtMs - Date.now();
  if (diffMs <= 0) return null;

  const lang = i18nService.getLanguage();
  const isChinese = lang === 'zh';

  const minutes = Math.round(diffMs / 60_000);
  const hours = Math.round(diffMs / 3_600_000);
  const days = Math.round(diffMs / 86_400_000);

  if (diffMs < 60_000) {
    return isChinese ? '不到 1 分钟后' : 'in < 1 min';
  }
  if (diffMs < 3_600_000) {
    return isChinese ? `${minutes} 分钟后` : `in ${minutes} min`;
  }
  if (diffMs < 86_400_000) {
    return isChinese ? `${hours} 小时后` : `in ${hours} h`;
  }
  return isChinese ? `${days} 天后` : `in ${days} d`;
}

export function formatPayloadLabel(payload: ScheduledTaskPayload): string {
  if (payload.kind === 'systemEvent') {
    return `${i18nService.t('scheduledTasksFormPayloadKindSystemEvent')} 路 ${payload.text}`;
  }
  const timeoutLabel =
    typeof payload.timeoutSeconds === 'number' ? ` 路 ${payload.timeoutSeconds}s` : '';
  return `${i18nService.t('scheduledTasksFormPayloadKindAgentTurn')} 路 ${payload.message}${timeoutLabel}`;
}

/**
 * Resolve a channel name to a user-friendly display name via i18n + PlatformRegistry.
 * e.g. 'feishu' 鈫?'椋炰功', 'openclaw-weixin' 鈫?'寰俊', 'moltbot-popo' 鈫?'POPO'
 */
function resolveChannelDisplayName(channel: string): string {
  const platform = PlatformRegistry.platformOfChannel(channel);
  if (platform) {
    return i18nService.t(platform) || PlatformRegistry.get(platform).label;
  }
  // 未登记的渠道串原样显示（openclaw-weixin 这类），过一道引擎名替换再兜底。
  return replaceOpenClawBrandText(channel);
}

/** Localized label for a conversation peer kind ('direct' → 私聊/DM). */
function conversationPeerKindLabel(peerKind: string | undefined): string {
  switch (peerKind) {
    case ImPeerKind.Direct:
      return i18nService.t('scheduledTasksConvKindDirect');
    case ImPeerKind.Group:
      return i18nService.t('scheduledTasksConvKindGroup');
    case ImPeerKind.Channel:
      return i18nService.t('scheduledTasksConvKindChannel');
    default:
      return '';
  }
}

/** Dropdown label for a conversation option, e.g. "私聊 · 张三" instead of raw IDs. */
export function formatConversationOptionLabel(option: ScheduledTaskConversationOption): string {
  const name = option.displayName?.trim() || imConversationDisplayName(option.conversationId);
  const kind = conversationPeerKindLabel(
    option.peerKind ?? parseImConversationId(option.conversationId).peerKind,
  );
  return kind ? `${kind} · ${name}` : name;
}

/** Friendly rendering of a saved delivery target (bare peer id or full conversation id). */
export function formatDeliveryTarget(to: string): string {
  const kind = conversationPeerKindLabel(parseImConversationId(to).peerKind);
  const name = imConversationDisplayName(to);
  return kind ? `${kind} · ${name}` : name;
}

/**
 * Default notify target for a bot instance: the most recent direct (DM)
 * conversation, falling back to the most recent conversation of any kind.
 * The input list is already sorted by recency (listSessionMappings orders by
 * last_active_at DESC).
 */
export function pickDefaultConversation(
  conversations: readonly ScheduledTaskConversationOption[],
): ScheduledTaskConversationOption | undefined {
  if (conversations.length === 0) return undefined;
  const direct = conversations.find(
    conv =>
      (conv.peerKind ?? parseImConversationId(conv.conversationId).peerKind) === ImPeerKind.Direct,
  );
  return direct ?? conversations[0];
}

/**
 * Whether a conversation option refers to a saved delivery target. Saved targets
 * are normalized to the bare peer id at create time (see
 * applyAnnounceDeliveryNormalization), so options also match by their peer id
 * or trailing segment.
 */
export function conversationOptionMatchesValue(
  channel: string,
  optionConversationId: string,
  selectedValue: string,
): boolean {
  // Compare case-insensitively: conversation ids derive from lowercased
  // OpenClaw session keys, while saved delivery targets are restored to the
  // channel-native casing at save time (see applyAnnounceDeliveryNormalization).
  const optionId = optionConversationId.trim().toLowerCase();
  const value = selectedValue.trim().toLowerCase();
  if (!optionId || !value) return false;
  if (optionId === value) return true;
  if (parseImConversationId(optionId).peerId === value) return true;
  if (optionId.endsWith(`:${value}`)) return true;

  const platform = PlatformRegistry.platformOfChannel(channel);
  if (platform === 'nim' && optionId.endsWith(`|${value}`)) return true;

  return false;
}

/**
 * Whether a channel option corresponds to the selected channel/account pair.
 * Single-instance options carry no accountId and match regardless of the
 * saved delivery accountId, which save-time normalization may stamp with the
 * bot account owning the target conversation.
 */
export function channelOptionMatchesSelection(
  option: ScheduledTaskChannelOption,
  channelValue: string,
  accountId: string | undefined,
): boolean {
  if (option.value !== channelValue) return false;
  return option.accountId ? option.accountId === accountId : true;
}

/**
 * Display label for a channel option. Multi-instance platforms get a
 * "平台 · 实例名" suffix only when more than one instance of that platform is
 * present; unnamed instances fall back to an ordinal instead of an account id.
 */
export function formatChannelOptionLabel(
  option: ScheduledTaskChannelOption,
  allOptions: readonly ScheduledTaskChannelOption[],
): string {
  const platform = PlatformRegistry.platformOfChannel(option.value);
  const platformLabel = platform
    ? i18nService.t(platform) || PlatformRegistry.get(platform).label
    : option.label || option.value;
  if (!option.accountId) return platformLabel;

  const siblings = allOptions.filter(o => o.value === option.value && o.accountId);
  if (siblings.length <= 1) return platformLabel;

  const ordinal = siblings.findIndex(o => o.accountId === option.accountId) + 1;
  const instanceName =
    option.label.trim() || `${i18nService.t('scheduledTasksFormInstanceFallback')} ${ordinal}`;
  return `${platformLabel} · ${instanceName}`;
}

/**
 * Resolve a saved delivery target against known conversations so the label
 * shows the human-friendly name ("私聊 · 张三") instead of the raw peer id.
 */
function resolveDeliveryTargetLabel(
  channel: string,
  to: string,
  conversations?: readonly ScheduledTaskConversationOption[],
): string {
  const match = conversations?.find(option =>
    conversationOptionMatchesValue(channel, option.conversationId, to),
  );
  return match ? formatConversationOptionLabel(match) : formatDeliveryTarget(to);
}

/**
 * Channel label matching the form picker: platform name plus the instance
 * name when several instances of that platform exist ("企业微信 · 2 号").
 */
function resolveDeliveryChannelLabel(
  channel: string,
  accountId: string | undefined,
  channels?: readonly ScheduledTaskChannelOption[],
): string {
  if (channels) {
    const match = channels.find(option =>
      channelOptionMatchesSelection(option, channel, accountId),
    );
    if (match) return formatChannelOptionLabel(match, channels);
  }
  return resolveChannelDisplayName(channel);
}

/** Option lists (as loaded for the form pickers) used to prettify labels. */
export interface DeliveryLabelContext {
  conversations?: readonly ScheduledTaskConversationOption[];
  channels?: readonly ScheduledTaskChannelOption[];
}

export function formatDeliveryLabel(
  delivery: ScheduledTaskDelivery,
  context: DeliveryLabelContext = {},
): string {
  if (delivery.mode === 'webhook') {
    return delivery.to
      ? `${i18nService.t('scheduledTasksFormDeliveryModeWebhook')} 路 ${delivery.to}`
      : i18nService.t('scheduledTasksFormDeliveryModeWebhook');
  }

  if (!delivery.channel) {
    return delivery.mode === 'none'
      ? i18nService.t('scheduledTasksFormDeliveryModeNone')
      : i18nService.t('scheduledTasksFormDeliveryModeAnnounce');
  }

  // Mirror the form picker wording ("channel instance · conversation"); the
  // internal announce/none delivery mode is jargon to end users.
  const channelName = resolveDeliveryChannelLabel(
    delivery.channel,
    delivery.accountId,
    context.channels,
  );
  const toLabel = delivery.to
    ? ` · ${resolveDeliveryTargetLabel(delivery.channel, delivery.to, context.conversations)}`
    : '';
  return `${channelName}${toLabel}`;
}

export type PlanType = 'once' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'cron' | 'advanced';

export interface PlanInfo {
  planType: PlanType;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
  weekdays: number[];
  monthDay: number;
  year: number;
  month: number;
  day: number;
  cronExpr?: string;
  cronTz?: string;
}

const DEFAULT_PLAN_INFO: PlanInfo = {
  planType: 'daily',
  hour: 9,
  minute: 0,
  second: 0,
  weekday: 1,
  weekdays: [1],
  monthDay: 1,
  year: new Date().getFullYear(),
  month: new Date().getMonth() + 1,
  day: new Date().getDate(),
};

export function scheduleToPlanInfo(schedule: Schedule): PlanInfo {
  if (schedule.kind === 'at') {
    const date = new Date(schedule.at);
    if (!Number.isFinite(date.getTime())) return { ...DEFAULT_PLAN_INFO, planType: 'once' };
    return {
      planType: 'once',
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
      hour: date.getHours(),
      minute: date.getMinutes(),
      second: date.getSeconds(),
      weekday: DEFAULT_PLAN_INFO.weekday,
      weekdays: DEFAULT_PLAN_INFO.weekdays,
      monthDay: DEFAULT_PLAN_INFO.monthDay,
    };
  }

  if (schedule.kind === 'every') {
    return { ...DEFAULT_PLAN_INFO, planType: 'advanced' };
  }

  const parts = schedule.expr.trim().split(/\s+/);
  if (parts.length !== 5) return { ...DEFAULT_PLAN_INFO, planType: 'advanced' };

  const [minRaw, hourRaw, domRaw, , dowRaw] = parts;
  const min = parseField(minRaw);
  const hour = parseField(hourRaw);
  const dom = parseField(domRaw);
  const dow = parseField(dowRaw);

  if (!min || min.type !== 'value') {
    return { ...DEFAULT_PLAN_INFO, planType: 'advanced' };
  }

  // Hourly: M * * * *
  if (hour && hour.type === 'any' && dom && dom.type === 'any') {
    return { ...DEFAULT_PLAN_INFO, planType: 'hourly', minute: min.value };
  }

  if (!hour || hour.type !== 'value') {
    return { ...DEFAULT_PLAN_INFO, planType: 'advanced' };
  }

  const base: PlanInfo = {
    ...DEFAULT_PLAN_INFO,
    hour: hour.value,
    minute: min.value,
  };

  // Daily: M H * * *
  if (dom && dom.type === 'any' && dow && dow.type === 'any') {
    return { ...base, planType: 'daily' };
  }

  // Weekly: M H * * DOW (single value)
  if (
    dom &&
    dom.type === 'any' &&
    dow &&
    dow.type === 'value' &&
    dow.value >= 0 &&
    dow.value <= 6
  ) {
    return { ...base, planType: 'weekly', weekday: dow.value, weekdays: [dow.value] };
  }

  // Weekly: M H * * DOW,DOW,... (comma-separated)
  if (dom && dom.type === 'any' && dow && dow.type === 'list') {
    const days = [...new Set(dow.values)].sort((a, b) => a - b);
    if (days.length > 0 && days.every(d => d >= 0 && d <= 6)) {
      return { ...base, planType: 'weekly', weekday: days[0], weekdays: days };
    }
  }

  // Weekly: M H * * DOW,DOW,... (fallback for unsupported comma syntax)
  if (dom && dom.type === 'any' && dow === null) {
    const days = parseCommaSeparated(dowRaw);
    if (days && days.length > 0 && days.every(d => d >= 0 && d <= 6)) {
      return { ...base, planType: 'weekly', weekday: days[0], weekdays: days };
    }
  }

  // Monthly: M H DOM * *
  if (dom && dom.type === 'value' && dow && dow.type === 'any') {
    return { ...base, planType: 'monthly', monthDay: dom.value };
  }

  return { ...DEFAULT_PLAN_INFO, planType: 'cron', cronExpr: schedule.expr, cronTz: schedule.tz };
}

export function getTaskPromptText(task: ScheduledTask): string {
  return task.payload.kind === 'systemEvent' ? task.payload.text : task.payload.message;
}

/**
 * User-facing task status combining the enable switch, the live running
 * flag, and the last run result into one unambiguous label.
 */
export const TaskDisplayStatus = {
  Running: 'running',
  Queued: 'queued',
  Paused: 'paused',
  Success: 'success',
  Error: 'error',
  Skipped: 'skipped',
  Never: 'never',
} as const;
export type TaskDisplayStatus = typeof TaskDisplayStatus[keyof typeof TaskDisplayStatus];

/**
 * 该任务此刻是否「在同一个 IM 投递会话的队列里排队」。
 *
 * 判据完全委托给引擎侧现算的 `deliveryQueueAhead`（App 不重复推导——队列在引擎
 * 准入层的进程内存里，本地无法从 job state 复原）。字段缺席/null = 没在排队。
 */
export function isTaskQueuedForDelivery(task: ScheduledTask): boolean {
  return typeof task.state.deliveryQueueAhead === 'number';
}

/** 排队位置（前方还有几个 run）。没在排队时返回 null。 */
export function getTaskQueueAheadCount(task: ScheduledTask): number | null {
  return typeof task.state.deliveryQueueAhead === 'number'
    ? task.state.deliveryQueueAhead
    : null;
}

/**
 * [2026-11-19 产品第 3/4 条] 用户触发的执行在排队等**同一任务**在飞轮结束
 *（手动/对话触发执行时该任务正在跑，引擎排队而非拒绝）。判据同样委托引擎
 * 内存视图（`queuedBehindActiveRun`），App 不自行推导。
 */
export function isTaskQueuedBehindActiveRun(task: ScheduledTask): boolean {
  return task.state.queuedBehindActiveRun === true;
}

/**
 * 引擎报 `lastStatus: 'running'` 但早就没收尾时，多久之后不再当「运行中」。
 *
 * 这个标记由引擎在 run 开始时写进 job state，正常情况下结束时的写回会覆盖它。
 * 但写回会被丢：2026-09-27 当天日志里 116 次 `started` 对 115 次 `finished`，
 * 17:41:15 那一轮永远没有结局事件（引擎侧 receipt 却是 ok），标记就留在了 job
 * state 里，直到下一轮成功才被覆盖。这个标记是界面判「运行中」的依据之一 —— 于是
 * 任务早跑完了，卡片和详情页还在转，用户看到的就是「上个任务没停止」。
 *
 * 判据用 `lastRunAtMs`：它是**本轮开始时刻**，真在跑的任务也不会刷新它，所以
 * `now - lastRunAtMs` 就是这一轮已经过去的时间。取 15 分钟是为了留足余量 ——
 * 实测所有 cron 运行都在 3 分钟内（最长 65.7s），15 分钟足够长到不会误伤，
 * 又足够短到能在用户察觉之前把残留收掉。
 *
 * `lastRunAtMs` 为 null 时不做判断（保守认 Running）：没有起点就无从谈「陈旧」，
 * 宁可多显示一会儿运行中，也不能把真在跑的任务说成没跑。
 */
const RUNNING_STALE_MS = 15 * 60 * 1000;

/**
 * `runningAtMs` 分支的时效上限：一轮 agentTurn 的墙钟超时 + 容差。
 *
 * 引擎在 run 起飞时写 `runningAtMs`（run-admission.ts），收尾时清空（timer-outcomes
 * 的 applyJobResult）。但清空那一次状态推送会被丢：轮询早退（getGatewayClient 为
 * null）、ws 断连、快照回读（ready:false）都拿不到清空后的值 —— 残留的起点被
 * 「已运行 {duration}」拿去现算，数字每秒膨胀。所以这支判据必须自带时效闸。
 *
 * 上限取任务自己的 `timeoutSeconds`（缺省对齐引擎 AGENT_TURN_SAFETY_TIMEOUT_MS
 * = 60 分钟）：真在跑的轮次最长就活到墙钟上限，越过上限（+容差吸收 abort/finalize
 * 时序差，与 isScheduledTaskTimeoutFailure 同一对常量）还挂着的起点一定不是这一轮。
 * 不能复用上面的 15 分钟：那是对「引擎没写 runningAtMs 时代」实测时长的经验值，
 * 套到这里会把配了长超时的真在跑任务误判成没在跑。
 */
function resolveRunningAtStaleLimitMs(payload: ScheduledTaskPayload): number {
  const timeoutSeconds =
    payload.kind === 'agentTurn' ? payload.timeoutSeconds : undefined;
  // 与 isScheduledTaskTimeoutFailure 同一约定：配了 ≤0（引擎按「无上限」处理）或
  // 没配时按缺省安全上限兜底，渲染层不重复引擎的分支逻辑。
  const effectiveTimeoutSeconds =
    typeof timeoutSeconds === 'number' && timeoutSeconds > 0
      ? timeoutSeconds
      : DEFAULT_AGENT_TURN_TIMEOUT_SECONDS;
  return effectiveTimeoutSeconds * 1000 + TIMEOUT_DURATION_TOLERANCE_MS;
}

export function getTaskDisplayStatus(task: ScheduledTask): TaskDisplayStatus {
  const { state } = task;
  // 排队优先于其它所有判定（2026-11-16）：排队 = 已到点、启用中、目标被别的 run
  // 占着。任务没坏、也没闲着，只是在等 —— 这是介于「运行中」与「等待下次运行」
  // 之间被引擎串行化出来的第四态，不先判它就会落回「上次运行 成功」，用户读成
  // 「任务没执行」（这正是排队可见性要治的问题）。
  if (isTaskQueuedForDelivery(task)) {
    return TaskDisplayStatus.Queued;
  }
  // 同任务执行排队（2026-11-19）：与投递排队同优先级 —— 任务没坏，只是在等
  // 当前这轮跑完，排在 running 判定之前才不会显示成「正在运行」（在飞的
  // 是上一轮触发，不是这次点击的那次）。
  if (isTaskQueuedBehindActiveRun(task)) {
    return TaskDisplayStatus.Queued;
  }
  if (state.runningAtMs) {
    // 引擎收尾写 `lastRunAtMs = result.startedAt`，与起飞时写的 runningAtMs 同一
    // 毫秒值；顺序执行的前一轮起点又必然更早。所以 `lastRunAtMs >= runningAtMs`
    // 是零误报的「这一轮早已收尾」信号 —— 起点还在只是清空它的那次推送没送到。
    // （settlePendingRun 的派发锁判据用的就是同款比较，两边口径一致。）
    const concluded =
      state.lastRunAtMs !== null && state.lastRunAtMs >= state.runningAtMs;
    if (!concluded && Date.now() - state.runningAtMs <= resolveRunningAtStaleLimitMs(task.payload)) {
      return TaskDisplayStatus.Running;
    }
    // 残留：concluded 或越过墙钟上限。**直接**按「上一次运行」的如实结论判 —— 不能
    // 掉进下面 lastStatus === 'running' 那支：映射层（mapGatewayTaskState）见
    // runningAtMs 有值就把 lastStatus 翻成了 running，那是同一个标记污染出来的
    // 同源证据，不是独立判据，经 15 分钟闸会把 Running 续回来。
    return classifySettledTaskStatus(task);
  }
  if (state.lastStatus === 'running') {
    const startedAtMs = state.lastRunAtMs;
    if (startedAtMs === null || Date.now() - startedAtMs <= RUNNING_STALE_MS) {
      return TaskDisplayStatus.Running;
    }
    // 残留：本轮早就过了任何可能的运行时长，引擎却没留下结局。按「上一次运行」
    // 的如实结论往下判 —— running 不是结论，不该被当成结论展示。
  }
  return classifySettledTaskStatus(task);
}

/** 「不再运行中」之后的终局分类：按启用态与上一次运行结论如实判。 */
function classifySettledTaskStatus(task: ScheduledTask): TaskDisplayStatus {
  const { state } = task;
  if (!task.enabled) return TaskDisplayStatus.Paused;
  if (state.lastStatus === 'success') return TaskDisplayStatus.Success;
  if (state.lastStatus === 'error') return TaskDisplayStatus.Error;
  if (state.lastStatus === 'skipped') return TaskDisplayStatus.Skipped;
  return TaskDisplayStatus.Never;
}

export const taskDisplayStatusLabelKey: Record<TaskDisplayStatus, string> = {
  [TaskDisplayStatus.Running]: 'scheduledTasksStatusRunning',
  [TaskDisplayStatus.Queued]: 'scheduledTasksStatusQueued',
  [TaskDisplayStatus.Paused]: 'scheduledTasksStatusPaused',
  [TaskDisplayStatus.Success]: 'scheduledTasksStatusSuccess',
  [TaskDisplayStatus.Error]: 'scheduledTasksStatusError',
  [TaskDisplayStatus.Skipped]: 'scheduledTasksStatusSkipped',
  [TaskDisplayStatus.Never]: 'scheduledTasksStatusNever',
};

/**
 * Whether the task's saved payload model no longer resolves against the
 * current model catalog (package reshuffle, provider removal, ...).
 * Mirrors the TaskForm validation so the list/detail surfaces can flag the
 * same condition without opening the editor: a task in this state fails its
 * next run — the engine rejects payload.model outside its allowlist instead
 * of falling back to the default model.
 */
/**
 * True when the engine's own error text says the task's model is unavailable:
 * either the cron allowlist rejected payload.model (the engine's exact
 * "model not allowed" verdict) or the provider said model-not-found /
 * access-denied. This is the strongest signal that the model is genuinely
 * dead upstream — the renderer catalog can lag behind the engine.
 */
export function isScheduledTaskModelUnavailable(
  task: ScheduledTask,
  availableModels: Model[],
): boolean {
  // Only trust the catalog check once the server model list has synced: the local
  // bootstrap list has no server entries, so every server-model task would
  // false-positive as "unavailable" during the first seconds after launch.
  // (Same gate as the resolveOpenClawModelRef diagnostic.)
  if (!availableModels.some(model => model.isServerModel)) return false;
  const modelRef = task.payload.kind === 'agentTurn' ? task.payload.model?.trim() : '';
  if (!modelRef) return false;

  // Engine verdict: the last run failed with a model-availability error (model
  // deleted upstream, access revoked). The renderer catalog can lag behind the
  // engine's allowlist, so the engine's own error text is the strongest signal —
  // show the "re-pick the model" guidance even while the catalog still lists
  // the model. Success nulls out lastError, so this never contradicts a green run.
  //
  // 例外：`InsufficientBalanceForModelCost`（预扣费「余额够别的、只是不够这一轮」）不算
  // 「模型不可用」—— 模型是好的，是这一轮跑不起，横幅该说的是换一个便宜档而不是重选
  // 模型（与上面 resolveScheduledTaskOnlyErrorKey 同一口径，也别改
  // isScheduledTaskModelUnavailableError 本身：main 侧换模型要用它）。
  const lastError = task.state.lastError;
  if (
    lastError
    && isScheduledTaskModelUnavailableError(lastError)
    && classifyErrorKey(lastError) !== CoworkErrorI18nKey.InsufficientBalanceForModelCost
  ) {
    return true;
  }

  // 服务端原因优先：lastError 已经明说是欠费/额度用尽，就不要再落到下面的目录判定
  // —— 那时「ref 不在目录里」只是套餐随充值状态变化的表征（没钱 → 服务端不返回该
  // 模型），而 banner 会劝用户「重新选择模型」，对没钱这件事毫无帮助。2026-09-27
  // 账号 17800000012 实测：403 欠费的任务横幅挂着「模型不可用」，用户以为自己选错了模型。
  if (lastError && isLobsterAIQuotaExhaustedError(lastError)) return false;

  // Catalog verdict: the ref no longer resolves against the synced model list.
  // This fires regardless of run status: an admin disabling a model removes it
  // from the list while the engine's config-synced allowlist still admits it
  // (until the next login/sync), so runs can even stay green for a while —
  // which is exactly why the user needs the hint. The banner copy states the
  // fact ("no longer in the list, consider switching") instead of predicting
  // the next run will fail, so it never contradicts a successful last run.
  return resolveOpenClawModelRef(modelRef, availableModels) === null;
}

/**
 * Trust the saved model ref in the edit form while it is untouched and the
 * task's last run succeeded: the engine's allowlist just accepted the ref,
 * and the renderer catalog (login-delivered model list) can lag or disagree
 * with the engine. Flagging it as invalid would block saving unrelated
 * edits (schedule, prompt) and force the user to re-pick a model that
 * actually works. Once the user picks a different model, normal form
 * validation resumes.
 */
export function isSavedTaskModelRefTrusted(
  task: ScheduledTask,
  modelId: string | undefined,
): boolean {
  const savedRef = task.payload.kind === 'agentTurn' ? task.payload.model?.trim() : '';
  if (!savedRef || !modelId?.trim()) return false;
  if (modelId.trim() !== savedRef) return false;
  return task.state.lastStatus === 'success';
}

// ── 任务正文频率词与调度的错配提示 ──────────────────────────────────────────────

/**
 * 2026-11-05 现场（诊断包 7e16bbaf，娱乐新闻推荐）：任务正文写「每天」，调度却是
 * 每 10 分钟一次的 cron 表达式 —— 用户中途把「每天」手滑改成「每次」后，引擎近
 * 史回灌块的频率级防重复判据（当天已有产出 → NO_REPLY，见 openclaw run-recent-history.runtime.ts 的
 * FOOTER 第 5 条）失去前提，每 10 分钟一轮全量查重出稿。这是**用户输入层的错配**，
 * 引擎侧拦不住（「每次」是合法语义、改文案是用户自己的动作），只能在表单上提示。
 *
 * 判定方向是「不一致」而非「更密」：正文写「每天」配每周调度同样是错配（说要
 * 每天收、实际每周才发）。非阻断——有意高频跑、依赖引擎 NO_REPLY 兜底的用户
 * 可以无视它。
 *
 * 词表刻意保守（每周/每天/每小时的原词）：「每次」「不要重复」这类措辞不构成
 * 频率约束；认不出的 cron 形态（dow 列表之外还有 dom/month 组合的复杂表达式）
 * 直接不判——宁可漏报，不能对着看不懂的表达式乱报警。
 */
const PROMPT_FREQUENCY_PATTERNS: Array<{ re: RegExp; intervalMs: number }> = [
  { re: /每周|每星期/, intervalMs: 7 * 24 * 3600_000 },
  { re: /每天|每日/, intervalMs: 24 * 3600_000 },
  { re: /每小时/, intervalMs: 3600_000 },
];

function promptImpliedMinIntervalMs(promptText: string): number | null {
  let widest: number | null = null;
  for (const { re, intervalMs } of PROMPT_FREQUENCY_PATTERNS) {
    if (re.test(promptText) && (widest === null || intervalMs > widest)) {
      widest = intervalMs;
    }
  }
  return widest;
}

function cronExprImpliedIntervalMs(expr: string): number | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minRaw, hourRaw, domRaw, , dowRaw] = parts;
  const min = parseField(minRaw);
  const hour = parseField(hourRaw);
  const dom = parseField(domRaw);
  const dow = parseField(dowRaw);
  if (!min || !hour || !dom || !dow) return null;

  // `*/N * * * *`：每 N 分钟。
  if (min.type === 'step' && hour.type === 'any' && dom.type === 'any' && dow.type === 'any') {
    return Math.max(1, min.step) * 60_000;
  }
  // `M * * * *`（minute 定点或列表、hour=*）：每小时级。列表形态（如 `0,30`）实际
  // 更密，但估 1h 只会漏报不会误报（保守方向取偏大）。
  if (hour.type === 'any' && dom.type === 'any' && dow.type === 'any') {
    return 3600_000;
  }
  // `M */N * * *`：每 N 小时。
  if (
    min.type === 'value' &&
    hour.type === 'step' &&
    dom.type === 'any' &&
    dow.type === 'any'
  ) {
    return Math.max(1, hour.step) * 3600_000;
  }
  // dom 约束（每月某天）：月级。
  if (dom.type !== 'any') return 30 * 24 * 3600_000;
  // dow 约束（每周某天/某些天）：周级（列表形态实际更密，保守偏大）。
  if (dow.type !== 'any') return 7 * 24 * 3600_000;
  // 定点 `M H * * *`：日级。
  return 24 * 3600_000;
}

function planTypeImpliedIntervalMs(planType: PlanType, cronExpr: string): number | null {
  switch (planType) {
    case 'hourly':
      return 3600_000;
    case 'daily':
      return 24 * 3600_000;
    case 'weekly':
      return 7 * 24 * 3600_000;
    case 'monthly':
      return 30 * 24 * 3600_000;
    case 'cron':
      return cronExprImpliedIntervalMs(cronExpr);
    default:
      // once（单次无频率语义）、advanced（既有任务、表单不暴露调度细节）不判。
      return null;
  }
}

// ── Cron 时区名校验 ────────────────────────────────────────────────────────────

/**
 * 2026-11-05 现场：用户在「Cron 时区」填了 `bejing`（既拼错、也不是 IANA 名），
 * 表单原样透传给引擎，`cron.add` 才在第三方 cron 库（croner 的 CronDate/toTZ）
 * 里炸掉，一整段英文原文糊到「保存失败：」后面。
 *
 * 判据与引擎**同源**：引擎那条链最终就是 `new Intl.DateTimeFormat(..., {
 * timeZone: tz })`（croner dist 的 toTZ），所以这里用同一个 API 试一遍即可 ——
 * 既不会误拦引擎认得的别名（US/Eastern、PRC、Japan 之类），也不会放过引擎认
 * 不出的写法（Asia/Beijing、GMT+8、bejing）。空串合法（留空 = 用系统时区）。
 *
 * 注意 IANA 名录里**没有**裸城市名/中文拼音（beijing、shanghai 都非法），这是
 * 用户最容易踩的一脚 —— 校验文案因此要给出正确写法的例子。
 */
export function isValidCronTimeZone(tz: string): boolean {
  const value = tz.trim();
  if (!value) return true;
  try {
    // 只要构造成功就说明这个 zone id 认得；结果本身不用。
    const probe = new Intl.DateTimeFormat('en-US', { timeZone: value });
    return probe.resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

/**
 * 任务正文里的频率词与当前调度是否错配。非阻断提示用——不要接进 validate() 的
 * errors（那会挡住保存：有意高频运行的任务是合法形态）。
 */
export function isPromptScheduleFrequencyMismatch(
  promptText: string,
  planType: PlanType,
  cronExpr: string,
): boolean {
  const expected = promptImpliedMinIntervalMs(promptText);
  if (expected === null) return false;
  const actual = planTypeImpliedIntervalMs(planType, cronExpr);
  if (actual === null) return false;
  return actual !== expected;
}

/**
 * 运行历史的「未投递」徽标是否值得挂出来 —— 只看**用户有没有给任务选投递目标**。
 *
 * [2026-12-04 现场] 数字员工对话里建的「每日韩语学习」，通知方式是默认的
 * 「播报摘要」、没选任何渠道，运行成功后历史行却挂着黄色「未投递 · 请重新连接钉钉」。
 * 这一轮没有任何真实故障：模型正常跑完，结果也落进了对话。
 *
 * 成因有两层，都在引擎侧，客户端不改引擎，只在展示层收口：
 * ① 任务没写渠道时，引擎会自己挑一个「已配置的渠道」当投递目标（那台机器上
 *    配过钉钉，就挑中了钉钉），而不是「不投递」；
 * ② 挑中之后要先把结果落进对话、再往该渠道发一份。往渠道发这一步没成功时，
 *    整轮就记成 not-delivered —— 尽管「落进对话」本身已经就是投递。
 *
 * 于是 run 行上的 deliveryChannel 是**引擎替用户挑的渠道**，不代表用户配置过它；
 * 照它渲染就等于让用户去修一个自己从没选过的渠道。
 *
 * 判据必须落在 task.delivery（用户配置）上，不能用 run.deliveryChannel（引擎推断）。
 * 与任务级 mapGatewayTaskState 的 hasExplicitDeliveryTarget 同口径：announce 且
 * channel 不是「最近会话」(last) 才算用户选过目标；none 本来就没有投递。
 * 用户确实选了渠道时，投递失败照旧显示（他要的通知没到，必须看得见）。
 */
export function shouldShowRunDeliveryBadge(
  delivery: ScheduledTaskDelivery | null | undefined,
  deliveryStatus: string | null | undefined,
): boolean {
  if (deliveryStatus !== 'delivered' && deliveryStatus !== 'not-delivered') {
    return false;
  }
  // 投递成功照常给绿标：没选渠道也可能被引擎投出去，用户看得到结果是好事。
  if (deliveryStatus === 'delivered') {
    return true;
  }
  if (!delivery) {
    return false;
  }
  if (delivery.mode !== DeliveryMode.Announce) {
    return false;
  }
  const channel = delivery.channel?.trim();
  return Boolean(channel && channel !== DeliveryChannel.Last);
}
