import { classifyErrorKey, CoworkErrorI18nKey } from '../common/coworkErrorClassify';
import { isScheduledTaskContextOverflowError } from './contextOverflowFailure';
import { isScheduledTaskModelUnavailableError } from './modelUnavailable';
import { isScheduledTaskRateLimitError } from './rateLimitFailure';

/**
 * BUG-004（2026-11-03 定案）：判定「一轮定时任务的失败是不是**超时**」。
 *
 * 真实链路（诊断包 d:\tmp\bug004-diag，2026-10-15 08:04:59 run 9b9c52b3）：
 *   job 配了 timeoutSeconds=1000 → run 跑到 1000s 被墙钟 abort → transport 报
 *   `LLM request timed out`（AbortError 938s）→ **引擎把这句原文在 chat / cron 出口
 *   洗掉**，客户端拿到的只有两种形态：
 *   ① job 级 error 仍是原文 `LLM request timed out.`（job cc902030 现场实测）；
 *   ② 会话级被洗成 `⚠️ Agent couldn't generate a response. Note: some tool actions
 *      may have already been executed — please verify before retrying.`（job d115b4f6
 *      现场实测）→ 归类成 ModelNoVisibleReply，界面说「思考已完成，但没有输出内容」
 *      —— 与事实相反（模型 15 分钟一个字都没吐，是超时）。
 *
 * 所以判据不能只看 error 文本（②判不出来），**时长才是硬证据**：到点被墙钟掐死的
 * run，duration 必然贴着超时上限（现场 1005428ms vs 1000000ms 上限）。再叠一层
 * errorKey 白名单防误伤：明确的其他成因（欠费 / 模型没了 / 上下文溢出 / 限流 / 断网…）
 * 各有各的钩子，不属于超时。
 *
 * 超时上限与引擎对齐（openclaw/src/cron/service/timeout-policy.ts）：
 * agentTurn 显式配了 timeoutSeconds 用它，缺省 60 分钟（AGENT_TURN_SAFETY_TIMEOUT_MS）。
 * 客户端只读 job payload 的同一字段，不重复引擎的兜底逻辑 —— 配了 ≤0 的引擎按
 * 「无上限」处理（返回 undefined），这里同样放行 null 交由调用方按缺省处理。
 */

/** 到点掐死的 run，duration 与上限的差吸收窗口（引擎 finalize / abort 时序差）。 */
export const TIMEOUT_DURATION_TOLERANCE_MS = 30_000;

/** 引擎 agentTurn 缺省安全上限（timeout-policy.ts 的 AGENT_TURN_SAFETY_TIMEOUT_MS）。 */
export const DEFAULT_AGENT_TURN_TIMEOUT_SECONDS = 3600;

/**
 * 超时时 error 文本的归类白名单。`LLM request timed out` 直判（ModelResponseTimeout）；
 * 被引擎洗成「Agent couldn't generate a response」的落 ModelNoVisibleReply /
 * ModelRequestFailed；引擎给不出任何可识别形态的（null）也放进来 —— 时长已经触顶，
 * error 又说不出具体原因，超时是唯一自洽的解释。
 *
 * 与另外三条钩子（模型不可用 / 上下文溢出 / 限流）的**互斥**靠下面的显式排除：
 * 它们的判据不都进 ERROR_RULES（如 `Context overflow: prompt too large for the
 * model.` classify 为 null，会掉进白名单），时长贴着上限恰好撞上时不能抢判 ——
 * 判据与钩子**逐字同源**（与 CronJobService.logAutoRetryDecision 同一对函数），
 * 不另立一套，否则两边会各说各话。
 */
const TIMEOUT_ERROR_KEYS: ReadonlySet<string> = new Set([
  CoworkErrorI18nKey.ModelResponseTimeout,
  CoworkErrorI18nKey.ModelNoVisibleReply,
  CoworkErrorI18nKey.ModelRequestFailed,
  // 2026-12-01：引擎启动看门狗掐掉一轮的原文（`cron: isolated agent setup timed
  // out before runner start`）此前 classify 为 null，靠上面的 `key === null` 放行；
  // 它归到 CronSetupTimeout 之后补进白名单，让本判据对这句话**逐字不变**
  // （现场 duration 60s 远小于 3600s 上限，本就在时长闸 return false —— 这里只是
  // 把「不依赖 null」钉死，免得 timeoutSeconds 配得极短的任务行为发生漂移）。
  CoworkErrorI18nKey.CronSetupTimeout,
]);

export function isScheduledTaskTimeoutFailure(options: {
  lastError: string | null | undefined;
  durationMs: number | null | undefined;
  timeoutSeconds: number | null | undefined;
  /**
   * proxy 侧的证据（只有 main 进程拿得到）。本函数被渲染层共用
   *（renderer/components/scheduledTasks/utils.ts），所以证据必须由调用方传进来 ——
   * 本文件不能 import openclawTokenProxy。
   *
   * 为什么必须传（2026-11-05 加 endpointClosed）：本函数在
   * CronJobService.logAutoRetryDecision 里与另外三条钩子**并列**调用，判据不同源就会
   * 出现「日志说 timedOut=true、钩子却按 modelUnavailable 动手」的两套说法。端点关闭
   * 那一族（上游 400 `InvalidEndpoint.ClosedEndpoint`）尤其危险：原文被引擎洗成
   * schema 模板，不传证据就会被超时钩子抢走，拿同一个坏模型的 endpoint 再跑一轮。
   */
  evidence?: { preDeductionShortOfBalance?: boolean; endpointClosed?: boolean };
}): boolean {
  const { lastError, durationMs, timeoutSeconds, evidence } = options;
  // 没有时长证据就只剩文本 —— 文本被引擎洗过（形态②），单靠它会漏判，宁可不判
  // （超时重试是锦上添花，误把正常失败当超时去重跑三轮才是事故）。
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) {
    return false;
  }
  if (!lastError || !lastError.trim()) return false;

  const effectiveTimeoutSeconds =
    typeof timeoutSeconds === 'number' && timeoutSeconds > 0
      ? timeoutSeconds
      : DEFAULT_AGENT_TURN_TIMEOUT_SECONDS;
  const timeoutMs = effectiveTimeoutSeconds * 1000;
  if (durationMs < timeoutMs - TIMEOUT_DURATION_TOLERANCE_MS) return false;

  // 先让另外三条钩子认领（它们有换模型 / 等窗口的专门处置，超时重跑帮不上忙），
  // 剩下的才是超时的领地。证据由调用方传进来（理由见 options.evidence）。
  if (isScheduledTaskModelUnavailableError(lastError, evidence)) return false;
  if (isScheduledTaskRateLimitError(lastError, null)) return false;
  if (isScheduledTaskContextOverflowError(lastError)) return false;

  const key = classifyErrorKey(lastError);
  return key === null || TIMEOUT_ERROR_KEYS.has(key);
}
