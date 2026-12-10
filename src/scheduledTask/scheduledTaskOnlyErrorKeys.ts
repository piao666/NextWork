import { classifyErrorKey, CoworkErrorI18nKey } from '../common/coworkErrorClassify';
import { isScheduledTaskModelUnavailableError } from './modelUnavailable';

/**
 * 定时任务**专属**的报错归类 —— 只认「只有定时任务这条链路才会产生」的原因。
 *
 * [2026-11-04 抽共享] 原先长在
 * src/renderer/components/scheduledTasks/utils.ts 里，只有渲染侧用。当天用户报
 * （诊断包 娱乐新闻 e533d1f0，2026-10-15 现场）：同一句引擎原文，对话流里
 * main 落库的错误卡（surfaceCronRunFailureMessage → 通用 ERROR_RULES）说
 * 「访问流量太密集啦…」/「模型请求失败…」，而渲染侧错误条与任务详情页/运行
 * 历史说「当前任务模型暂不可用…」—— 同一失败两句话，用户要求统一。
 * 统一方向沿用 2026-10-10 用户拍板的「以详情页为准」：main 落库也先过这张表。
 * 所以本体抽到这层（main/renderer 都能 import、零渲染依赖 —— 本文件只依赖
 * classifyErrorKey 与 isScheduledTaskModelUnavailableError，两者都在共享层）。
 *
 * 返回 i18n key（两侧 i18n 表都必须收录这 8 个 key，文案一字不差 ——
 * coworkActiveError 的 isNamedCauseCopy 靠两侧文案前缀匹配决定错误条弹不弹，
 * 漂移即静默失弹）；返回 null 表示这条报错不是定时任务特有的，调用方继续走
 * 通用链（classifyErrorKey）。
 */

// 引擎两代判词都收（同一出口：isolated-agent/model-preflight.runtime.ts 的
// formatUnavailableReason 写进 run.error / job.state.lastError）：
//   现役：`This automation uses <provider>/<model> but the local provider preflight
//          failed at <baseUrl>. The candidate is unavailable for this run; ...`
//   退役（旧版文案，引擎源码已无，但历史 run 记录里可能还有）：
//          `... but the local provider endpoint is not reachable at ...`
// 2026-11-06 现场（诊断包 定时 科技动态 ca349836）：正则只认退役判词，现役的
// 「预检超时被跳过」从未命中这条归类，界面只剩孤零零的「跳过」状态词，用户
// 看不懂。判词核心是 local provider 探活失败（超时/不可达同义），两段一起收。
const LOCAL_PROVIDER_PRECHECK_SKIPPED_RE =
  /local provider (?:endpoint is not reachable|preflight failed)/i;
export { LOCAL_PROVIDER_PRECHECK_SKIPPED_RE };

/** True 当错误原文是本地 provider 探活失败（预检超时/不可达）——即「跳过」
 * 状态下唯一值得向用户解释的原因：不是任务坏了，是本地服务短暂没响应，
 * 下个计划时间自动重试。渲染层用它收窄 skipped 提示横幅的判面，其余跳过
 * 原因（disabled / not-due 等）没有对应的引擎错误文案，不显示。 */
export function isLocalProviderSkippedError(raw: string): boolean {
  return LOCAL_PROVIDER_PRECHECK_SKIPPED_RE.test(raw);
}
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
// 三条判词一字不差，一并收。渠道 id 一律不往外露。
const CRON_DELIVERY_CHANNEL_UNAVAILABLE_RE =
  /(?:delivery(?:\.failureDestination)?|failureAlert)\.channel\s+(?:is not configured|is not a known channel|must be one of)\s*:/i;
export { CRON_DELIVERY_CHANNEL_UNAVAILABLE_RE };

// 引擎在 `cron.add` / `cron.update` 上解析 `schedule.tz` 时，第三方 cron 库
// （croner 的 CronDate/toTZ）层层包装出来的英语原文，最外层再被网关包成
// `invalid cron.add params: ...`：
//   - `CronDate: Failed to convert date to timezone '<tz>'. ...`
//   - `toTZ: Invalid timezone '<tz>' or date.`
//   - `Please provide a valid IANA timezone (e.g. 'America/New_York', ...)`
//   - `Invalid time zone specified: <tz>`（注意与上一行不是同一个词：`timezone`
//     与 `time zone` 差一个空格，两条都得收）
// 2026-11-05 现场：用户把时区填成 `bejing`，表单底部整段糊出来（「保存失败:
// invalid cron.add params: CronDate: ...」）。表单侧现在会在提交前拦下来
// （utils.ts 的 isValidCronTimeZone），这条兜住漏网的入口与历史链路。
const CRON_INVALID_TIMEZONE_RE =
  /Failed to convert date to timezone|toTZ:\s*Invalid timezone|Please provide a valid IANA timezone|Invalid time zone specified:/i;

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

// 引擎在手动 run 收尾时落进运行历史的「slot 被在飞手动轮盖住」判词（
// openclaw/src/cron/service/ops-run.ts 的 CRON_SLOT_OVERLAPPED_MANUAL_RUN_ERROR）。
// 2026-11-19 产品第 2 条：自动 slot 与手动执行时间相近被抑制时，历史里要给
// 文字说明。原文是英文黑话，用户读不懂 —— 归类成一句中文。判词与引擎侧
// 常量一字不差，改任何一侧都要同步另一侧。
const CRON_SLOT_OVERLAPPED_MANUAL_RUN_RE =
  /cron scheduled slot skipped: overlapped by an active manual run/i;

// 本机登录凭证缺失的判词（2026-11-06 现场，诊断包 定时 每日分享一首古诗 2e712cff）：
// 测试者退出登录后定时任务照常触发，引擎向本机 token proxy 要凭证，proxy 守卫
// （openclawTokenProxy.ts：tokenGetter 无 accessToken 时）直接回
// 503 "No auth tokens available" —— 请求根本没出本机，与远端服务端无关。
// 引擎把它包成 `HTTP 503: "No auth tokens available"` 落进 run.error，此前无专属
// 判据，被通用表的 `\b50[023]\b` 规则说成「服务端出现错误，请稍后重试」——用户
// （测试原话）要求别叫「服务报错」：事实是账号未登录，重新登录即可。判词锚定
// proxy 的字面量（本机专属，上游服务不会回这句话），三种包裹形态（裸句 /
// `503 "..."` / `HTTP 503: "..."`）一并覆盖。普通对话有登录闸门拦着，撞到这句
// 的只有定时任务/后台任务，所以收在任务专属表。
const AUTH_TOKENS_UNAVAILABLE_RE = /No auth tokens available/i;

// 定时任务归属的数字员工已被删除（2026-12-03 诊断包 e9832650，用户拍板）。引擎在
// **调用模型之前**的准入检查就拒绝这一轮，原文固定形如
// `cron job agent is unavailable: <agentId>`（出口见 coworkErrorClassify 的
// CoworkErrorI18nKey.CronAgentDeleted 注释）。判据与分类表那条规则同源（见
// CRON_AGENT_DELETED_RE 的说明）。
const CRON_AGENT_DELETED_RE = /cron\s+job\s+agent\s+is\s+unavailable/i;

/** True 当错误原文是「定时任务归属的数字员工已删除」。CronJobService 据此**停掉
 * 任务**（不换模型、不改派 —— 数字员工有专门的人设/技能/指引，改派给普通对话
 * 结果会不一样）；渲染侧不直接用它，文案归类走 classifyErrorKey。 */
export function isCronAgentDeletedError(raw: string | null | undefined): boolean {
  return CRON_AGENT_DELETED_RE.test((raw ?? '').trim());
}

/**
 * 2026-11-04 起由 main 侧（surfaceCronRunFailureMessage）共用后新增的责任：
 * 那条链上调用方手里**没有** quota evidence（token proxy 的预扣费证据只有
 * 轮询侧拿得到），所以本函数对「引擎洗过的 403」在 main 落库时仍判不出面别
 * （返回 null → 通用链「模型请求失败」）。这与渲染侧各出口的判据完全一致，
 * 正是「同判据才同文案」的要求 —— main 单方面带 evidence 判成「模型不可用」
 * 反而会制造新的两句话。
 */
export function resolveScheduledTaskOnlyErrorKey(raw: string): string | null {
  if (CRON_DELIVERY_CHANNEL_REQUIRED_RE.test(raw)) {
    return 'scheduledTasksDeliveryChannelRequired';
  }
  if (CRON_DELIVERY_CHANNEL_UNAVAILABLE_RE.test(raw)) {
    return 'scheduledTasksDeliveryChannelUnavailable';
  }
  if (CRON_INVALID_TIMEZONE_RE.test(raw)) {
    return 'scheduledTasksInvalidCronTimezone';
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
  if (CRON_SLOT_OVERLAPPED_MANUAL_RUN_RE.test(raw)) {
    return 'scheduledTasksRunSlotOverlappedByManualRun';
  }
  if (LOCAL_PROVIDER_PRECHECK_SKIPPED_RE.test(raw)) {
    return 'scheduledTasksLocalProviderRetrying';
  }
  if (AUTH_TOKENS_UNAVAILABLE_RE.test(raw)) {
    return 'scheduledTasksAuthTokensUnavailable';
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
