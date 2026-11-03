import cronstrue from 'cronstrue/i18n';

import { classifyErrorKey, CoworkErrorI18nKey, isLobsterAIQuotaExhaustedError, looksLikeLocalizedErrorCopy } from '../../../common/coworkErrorClassify';
import { stripCronRecentRunHistoryBlock } from '../../../common/cronRecentRunHistory';
import { stripCronUnattendedPreamble } from '../../../common/cronUnattendedPreamble';
import { isScheduledTaskModelUnavailableError } from '../../../scheduledTask/modelUnavailable';
import { isScheduledTaskTimeoutFailure } from '../../../scheduledTask/timeoutFailure';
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

const LOCAL_PROVIDER_PRECHECK_SKIPPED_RE = /local provider endpoint is not reachable/i;
// 模型不可用类失败的判定（含 cron allowlist 拒绝）与 main 侧自动重试共用，
// 见 src/scheduledTask/modelUnavailable.ts。
// OpenClaw cron 投递前置校验：引擎侧一个可用渠道都没有（常见于任务投递
// 平台的连接已断开/失效）。原文是一大段带 CLI 指引的英文，用户看不懂，
// 归类成一句可行动的中文提示。
const CRON_DELIVERY_CHANNEL_REQUIRED_RE = /Channel is required|no configured channels detected/i;

// 引擎在 `cron.add` / `cron.update` 上校验 announce 靶标时抛的三条原文
// （openclaw/src/cron/delivery-channel-validation.ts 的 assertConfiguredAnnounceChannel）：
//   - `delivery.channel is not a known channel: <id>`  —— 渠道 id 根本没注册
//   - `delivery.channel is not configured: <id>`       —— 渠道注册了但客户端没配
//   - `delivery.channel must be one of: <a>, <b>`      —— 靶标指向的渠道当前不可投递
// 同一段校验还管 `delivery.failureDestination.channel` 与 `failureAlert.channel`，
// 三条判词一字不差，一并收。2026-11-03 线上（每日 09:50 必败）：微信开关关掉后任务
// 靶标仍指 `openclaw-weixin`，每次手动运行都弹 `运行任务失败: invalid cron.update
// params: delivery.channel is not configured: NextWork-weixin` —— 带内部渠道 id 的
// 英文原文，用户既看不懂也做不了。三条落到同一句：去把投递平台重新连上/打开。
// 渠道 id 一律不往外露。
const CRON_DELIVERY_CHANNEL_UNAVAILABLE_RE =
  /(?:delivery(?:\.failureDestination)?|failureAlert)\.channel\s+(?:is not configured|is not a known channel|must be one of)\s*:/i;

// 引擎的 fail-closed 检查：工作区里出现旧版本遗留的迁移状态文件时，每个 agent
// turn 都会被拒（openclaw/src/agents/workspace-legacy-state.ts）。原文是一整句
// 带 CLI 指引的英文（... requires migration for <path>; run openclaw doctor
// --fix.），用户既看不懂，也不该被要求去跑命令行。用「重启应用」收口——清理
// 发生在启动时。
const LEGACY_WORKSPACE_STATE_RE = /Legacy workspace setup state requires migration/i;

// 操作者取消类：暂停/删除任务时，引擎会取消正在跑的那一次运行，并把英文
// 原因写进 run.error（openclaw/src/cron/service/ops-mutations.ts、
// active-jobs.ts、"Cancelled by operator." 兜底）。这不是故障而是用户自己的
// 操作，原文透出只会让人以为任务坏了。历史记录里已落库的英文原文也靠这几条
// 规则翻回来，所以规则写在展示侧而不是改引擎文案。
const CRON_JOB_DISABLED_BY_OPERATOR_RE = /cron job disabled by operator/i;
const CRON_JOB_REMOVED_BY_OPERATOR_RE = /cron job removed by operator|Cancelled by operator/i;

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
 * 返回 i18n key；返回 null 表示这条报错不是定时任务特有的，调用方继续走通用链。
 */
export function resolveScheduledTaskOnlyErrorKey(raw: string): string | null {
  if (CRON_DELIVERY_CHANNEL_REQUIRED_RE.test(raw)) {
    return 'scheduledTasksDeliveryChannelRequired';
  }
  if (CRON_DELIVERY_CHANNEL_UNAVAILABLE_RE.test(raw)) {
    return 'scheduledTasksDeliveryChannelUnavailable';
  }
  if (LEGACY_WORKSPACE_STATE_RE.test(raw)) {
    return 'scheduledTasksLegacyWorkspaceData';
  }
  if (CRON_JOB_DISABLED_BY_OPERATOR_RE.test(raw)) {
    return 'scheduledTasksRunCancelledJobPaused';
  }
  if (CRON_JOB_REMOVED_BY_OPERATOR_RE.test(raw)) {
    return 'scheduledTasksRunCancelled';
  }
  if (LOCAL_PROVIDER_PRECHECK_SKIPPED_RE.test(raw)) {
    return 'scheduledTasksLocalProviderRetrying';
  }
  // ⚠️ 「余额够别的、只是不够这一轮」（上游预扣费 403）**不走这条**：模型本身是好的，
  // 只是这一轮按它的单价预算出来的预扣额超过了余额。说成「当前任务模型已不可用，请重新
  // 选择」会把用户支去找模型，而对话页走 classifyErrorKey 说的是「本轮预计消耗超出当前
  // 余额，可改用消耗更低的模型继续」—— 同一个事件在界面上不能有两种说法（2026-10-12
  // 测试报的正是「模型被关掉后提示余额不足」，两边都指错方向）。
  // 注意 isScheduledTaskModelUnavailableError 本身对这个 key 返回 true（main 侧自动换
  // 模型要用它），这里只是**文案归类**这一处收窄，不改那个判据。
  if (
    isScheduledTaskModelUnavailableError(raw)
    && classifyErrorKey(raw) !== CoworkErrorI18nKey.InsufficientBalanceForModelCost
  ) {
    return 'scheduledTasksFormValidationModelUnavailable';
  }
  // 限流在定时任务里有自己的说法（`scheduledTasksModelTemporarilyUnavailable`），
  // 与 cowork 通用限流文案不同 —— 定时任务没有「稍后手动重试」这个动作，文案要
  // 落在「任务会在下个周期自己再跑」上。
  if (classifyErrorKey(raw) === CoworkErrorI18nKey.RateLimit) {
    return 'scheduledTasksModelTemporarilyUnavailable';
  }
  return null;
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

export function formatScheduledTaskLastError(
  lastError: string,
  evidence?: ScheduledTaskErrorEvidence,
): string {
  const ownKey = resolveScheduledTaskOnlyErrorKey(lastError);
  if (ownKey) {
    return i18nService.t(ownKey);
  }
  const errorKey = classifyErrorKey(lastError);
  // 余额不足统一走企业版文案，与任务对话页（coworkErrorDisplay 的
  // translateCoworkErrorKey）说同一句。企业员工自己没有充值入口，「请充值后重试」
  // 对他不可执行 —— 2026-09-26 用户反馈：同一个余额不足，运行历史说「API 余额
  // 不足，请充值后重试。」、点进任务对话页说「当前余额不足，请企业管理员充值
  // 后继续使用」，并排看是两句不同的话。IM 回执同步（imGatewayManager）。
  if (errorKey === CoworkErrorI18nKey.InsufficientBalance) {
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
 */
export function stripCronMetadataPrefix(text: string): string {
  return stripCronRecentRunHistoryBlock(
    stripCronUnattendedPreamble(
      text.replace(/^\s*\[cron:[^\]\n]*\]\s*/, '').replace(CRON_TIME_CONTEXT_LINES_RE, ''),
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
  Paused: 'paused',
  Success: 'success',
  Error: 'error',
  Skipped: 'skipped',
  Never: 'never',
} as const;
export type TaskDisplayStatus = typeof TaskDisplayStatus[keyof typeof TaskDisplayStatus];

/**
 * 引擎报 `lastStatus: 'running'` 但早就没收尾时，多久之后不再当「运行中」。
 *
 * 这个标记由引擎在 run 开始时写进 job state，正常情况下结束时的写回会覆盖它。
 * 但写回会被丢：2026-09-27 当天日志里 116 次 `started` 对 115 次 `finished`，
 * 17:41:15 那一轮永远没有结局事件（引擎侧 receipt 却是 ok），标记就留在了 job
 * state 里，直到下一轮成功才被覆盖。而**引擎从不写 `runningAtMs`**（state_json
 * 里根本没这个字段），这个标记是界面判「运行中」的唯一依据 —— 于是任务早跑完了，
 * 卡片和详情页还在转，用户看到的就是「上个任务没停止」。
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

export function getTaskDisplayStatus(task: ScheduledTask): TaskDisplayStatus {
  const { state } = task;
  if (state.runningAtMs) return TaskDisplayStatus.Running;
  if (state.lastStatus === 'running') {
    const startedAtMs = state.lastRunAtMs;
    if (startedAtMs === null || Date.now() - startedAtMs <= RUNNING_STALE_MS) {
      return TaskDisplayStatus.Running;
    }
    // 残留：本轮早就过了任何可能的运行时长，引擎却没留下结局。按「上一次运行」
    // 的如实结论往下判 —— running 不是结论，不该被当成结论展示。
  }
  if (!task.enabled) return TaskDisplayStatus.Paused;
  if (state.lastStatus === 'success') return TaskDisplayStatus.Success;
  if (state.lastStatus === 'error') return TaskDisplayStatus.Error;
  if (state.lastStatus === 'skipped') return TaskDisplayStatus.Skipped;
  return TaskDisplayStatus.Never;
}

export const taskDisplayStatusLabelKey: Record<TaskDisplayStatus, string> = {
  [TaskDisplayStatus.Running]: 'scheduledTasksStatusRunning',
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
